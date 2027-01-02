import { initializeIFrameContext } from './iframe-patches';
import { initializeMainContext, unpatchedNodeProto } from './main-patches';
import { initializeEventHandlerAttributes } from './event-handler-attributes';
import { FragmentDocument } from './fragment-document';
import { executeScriptsInPiercedFragment } from './script-execution';
import { warnAboutNamedIframes } from './named-iframes-warning';
import { WebFragmentError } from './utils/web-fragment-error';
import {
	addReframedIframeMarker,
	hasReframedIframeMarker,
	removeReframedIframeMarker,
} from './utils/reframed-iframe-url';

type ReframedOptions = {
	pierced: boolean;
	shadowRoot: ShadowRoot;
	wfDocumentElement: HTMLElement;
	bound: boolean;
	headers?: Record<string, string>;
	name: string;
	/**
	 * Whether named iframes of the fragment become frames of the main window (`exportNamedIframes` in the gateway's
	 * fragment config). For a fetched fragment, the gateway's response header decides instead.
	 */
	exportNamedIframes?: boolean;
	/**
	 * How long the fragment's load event waits for a nested iframe, in milliseconds (`nestedIframeLoadTimeout` in the
	 * gateway's fragment config). For a fetched fragment, the gateway's response header decides instead.
	 */
	nestedIframeLoadTimeout?: number;
};

/**
 * Response header with which the gateway tells the browser the fragment's `exportNamedIframes` config.
 */
export const EXPORT_NAMED_IFRAMES_HEADER = 'x-web-fragment-export-named-iframes';

/**
 * The same for the fragment's `nestedIframeLoadTimeout` config.
 */
const NESTED_IFRAME_LOAD_TIMEOUT_HEADER = 'x-web-fragment-nested-iframe-load-timeout';

/**
 * Creates a new reframed context for a fragment that virtualizes the DOM and browser APIs using a monkey-patched
 * hidden iframe, the reframed iframe.
 *
 * The fragment will be initialized by fetching the initial html from `reframedSrc` unless `options.pierced` is set to true in which case `option.shadowRoot` will be used to initialize the fragment.
 *
 * The window.location in the reframed context is always initialized to `reframedSrc`.
 *
 * @param reframedSrc source url of the reframed context
 * @param options options to configure the reframed context
 * @returns the reframed iframe, a promise that resolves when the fragment is ready (a pierced fragment can be portaled from then
 * on, even if some of its scripts still wait for a parser-blocking script to load), a promise that settles once the
 * fragment finished loading or failed to load, and a function that removes all listeners the fragment registered on the
 * host window and document
 */
export function reframed(
	reframedSrc: string,
	options: ReframedOptions,
): {
	iframe: HTMLIFrameElement;
	ready: Promise<void>;
	loaded: Promise<void>;
	abort: () => void;
} {
	initializeMainContext();

	const wfDocumentElement = options.wfDocumentElement;

	if (import.meta.env.DEV) {
		console.debug('web-fragment init', { source: reframedSrc, pierced: options.pierced });
	}

	// Abort controller used to remove any event listeners that the fragment registered on the host context
	// when the fragment is destroyed. It is created eagerly so that the host can abort it even before the
	// iframe has loaded.
	const fragmentAbortController = new AbortController();

	/**
	 * Create the reframed iframe, which we'll use to load scripts into, but hide it from the viewport.
	 * It's important that we set the src of the iframe before we insert the element into the body
	 * in order to prevent loading the iframe twice when the src is changed later on.
	 *
	 * The src carries a marker that tells the gateway that this is reframed's own iframe, which gets the reframed stub
	 * document, rather than an iframe of the fragment, which gets the fragment's page (see web.ts).
	 * The marker is removed from the iframe's location before any fragment script runs.
	 */
	const iframe = document.createElement('iframe');
	iframe.hidden = true;
	iframe.src = addReframedIframeMarker(reframedSrc);
	iframe.name = `wf:${options.name}`;
	// We can append the iframe to the main document only once the iframe[src] is set.
	// This is especially the case in Firefox where an extra history record is created for iframes
	// appended for at least one turn of the event loop (a task), which then have their src is set.
	document.body.appendChild(iframe);

	const reframeMetadata: ReframedMetadata = {
		iframe,
	};

	const reframedShadowRoot = Object.assign(options.shadowRoot, {
		[reframedMetadataSymbol]: reframeMetadata,
	});

	reframeMetadata.exportNamedIframes = options.exportNamedIframes;
	reframeMetadata.nestedIframeLoadTimeout = options.nestedIframeLoadTimeout;

	// When the fragment is destroyed, remove the iframes it inserted into the light DOM of its host (see nested-iframes.ts)
	fragmentAbortController.signal.addEventListener('abort', () => reframeMetadata.nestedIframes?.destroy(), {
		once: true,
	});

	// Point out named cross-origin iframes that might need exportNamedIframes, see named-iframes-warning.ts
	warnAboutNamedIframes(reframedShadowRoot, options.name, fragmentAbortController.signal);

	/**
	 * Initialize a promise and resolver for monkeyPatchIFrameDocument.
	 * We need to know when monkeyPatchIFrameDocument resolves so we can return from reframe()
	 * since this happens after the iframe loads.
	 */
	let { promise: iframeReady, resolve: resolveIframeReady } = Promise.withResolvers<FragmentDocument>();

	/**
	 * Settles once the fragment finished loading (resolves right after the fragment's own window load event)
	 * or failed to load (rejects with the reason). The host turns this into load and error events.
	 * Only the first outcome counts: for example a fragment that failed to fetch still goes through its init.
	 */
	const { promise: loaded, resolve, reject } = Promise.withResolvers<void>();
	// The caller decides whether and how to report the failure, so don't let it surface as an unhandled rejection.
	loaded.catch(() => {});
	// A fragment that was destroyed reports nothing anymore, so `loaded` never settles then. An iframe that was removed
	// fires neither load nor error either.
	const { signal } = fragmentAbortController;
	const resolveLoaded = () => {
		if (!signal.aborted) resolve();
	};
	const rejectLoaded = (reason: unknown) => {
		if (!signal.aborted) reject(reason);
	};

	let alreadyLoaded = false;
	let markedReloadAttempted = false;
	let loadedDocument: Document | null = null;
	let pendingHardNavigationHref: string | null = null;

	iframe.addEventListener('load', () => {
		// The iframe also loads whenever the parser of its document is closed, which doesn't replace the document.
		if (loadedDocument && iframe.contentDocument === loadedDocument) return;

		if (alreadyLoaded) {
			// iframe reload detected!
			// this means that the fragment app attempted to reload or hard navigate to a different url

			// The fragment's JS context is gone, so remove the listeners it registered on the main window and document.
			// We don't rely on the iframe's "unload" event for this, because Chromium blocks it.
			fragmentAbortController.abort(FRAGMENT_DESTROYED);

			if (options.bound) {
				// Workaround for a weird Safari (v26) bug
				// - In Safari, if we hard navigate away from the host page, for example from /foo to /bar
				// - and then hit the back button
				// - the /foo host app will cause reframed iframes to be recreated (correctly) with iframe[src=/foo] however the browser makes network request for /bar and feeds the iframe with /bar
				// - this is very bizarre and there is no public mention of this issue however Safari is known to have bugs related to bfcache, so this might be related
				// - the workaround is to:
				//   - intercept the load event to know that the iframe is being reloaded
				//   - save the url we are trying to hard navigate to in pendingHardNavigationHref
				//   - restore the location of the iframe to host's location.href
				//   - catch the second load event, and update the host's location.href to pendingHardNavigationHref
				//
				// Related test location-and-history.spec.ts#hard nav and reload behavior in a bound fragment
				if (pendingHardNavigationHref) {
					location.href = pendingHardNavigationHref;
				} else {
					pendingHardNavigationHref = removeReframedIframeMarker(iframe!.contentWindow!.location.href);
					iframe.contentWindow!.location.href = addReframedIframeMarker(location.href);
				}
			} else {
				// TODO: what to do here?
				// should we recreate the fragment with the new src?
				// the current fragment is broken because the JS code was unloaded, so we can't resurrect it any more
				// for now we just blow away the content
				console.warn('unbound fragment reload detected, clearing fragment content!');
				reframedShadowRoot.innerHTML = '';
			}
			return;
		}

		// When the user goes back to the host page, Safari can load a recreated iframe from the url in its session
		// history instead of from iframe[src] (see the Safari workaround above). That url doesn't carry the marker, since
		// reframed removes it, so the gateway serves the fragment's page instead of the stub. Load the stub once more.
		const loadedStub =
			iframe.contentDocument?.title === 'Web Fragments: reframed' ||
			// TODO: remove in version 0.9 or later (but before 1.0)
			iframe.contentDocument?.title === '';

		if (!loadedStub && !markedReloadAttempted && isUnmarkedSameOriginDocument(iframe)) {
			markedReloadAttempted = true;
			iframe.contentWindow!.location.replace(addReframedIframeMarker(reframedSrc));
			return;
		}
		alreadyLoaded = true;

		// see web.ts, section "Handle requests of the reframed iframe" for more details

		if (!loadedStub) {
			// TODO: make this a warning and only later an error
			const initError = new WebFragmentError(
				`Fragment realm init error!\n` +
					`Loading fragment "${options.name}" failed. The reframed iframe loaded unexpected content for ${new URL(reframedSrc, location.href).href}!\n` +
					`Expected document title to be "Web Fragments: reframed" but was "${iframe.contentDocument?.title}"\n` +
					`Ensure that the Web Fragment gateway contains a fragment registration with "routes.navigations" matching path: ${new URL(reframedSrc, location.href).pathname}` +
					(!iframe.contentDocument
						? '\nAdditionally, ensure that the response for the reframed iframe is not delivered with the "X-Frame-Options" response header set to "deny".'
						: ''),
			);
			rejectLoaded(initError);
			throw initError;
		}

		// The fragment must see its own url, so remove the marker before any fragment script runs.
		const iframeWindow = iframe.contentWindow!;
		iframeWindow.history.replaceState(
			iframeWindow.history.state,
			'',
			removeReframedIframeMarker(iframeWindow.location.href),
		);
		updateNavigationActivation(iframeWindow);
		keepReframedIframeMarkerOnNavigations(iframeWindow);

		loadedDocument = iframe.contentDocument!;
		const fragmentDocument = new FragmentDocument(iframe, {
			root: reframedShadowRoot,
			wfDocumentElement,
			signal: fragmentAbortController.signal,
		});
		fragmentDocument.onOpen = () => {
			nativeAddEventListener.call(fragmentDocument.window, 'load', () => {
				// Let the listeners of the fragment run first.
				setTimeout(() => {
					if (import.meta.env.DEV) {
						console.debug('web-fragment loaded', { source: reframedSrc, shadowRoot: reframedShadowRoot });
					}
					resolveLoaded();
				});
			});
		};
		fragmentDocument.open().then(() => {
			initializeIFrameContext(
				iframe,
				reframedShadowRoot,
				wfDocumentElement,
				options.bound,
				fragmentAbortController,
				fragmentDocument,
				options.name,
			);
			initializeEventHandlerAttributes(reframedShadowRoot, fragmentDocument);
			reframeMetadata.fragmentDocument = fragmentDocument;
			resolveIframeReady(fragmentDocument);
		}, rejectLoaded);
	});

	let ready: Promise<void>;
	let parsed: Promise<void>;

	if (options.pierced) {
		const reframing = reframeFromTarget(reframedShadowRoot, iframeReady, signal);
		parsed = reframing.then(({ scriptsRun }) => scriptsRun);
		// Don't make portaling wait for parser-blocking scripts, which can take long to load.
		ready = reframing.then(() => {});
		ready.catch(() => {}); // reported via parsed
	} else {
		parsed = reframeWithFetch(reframedSrc, options, iframeReady, rejectLoaded, signal);
		ready = parsed;
	}

	// The fragment's html has been parsed, so the browser can do the rest: it runs the module and defer scripts, and fires
	// DOMContentLoaded and load. A fragment that failed to load must be closed too, because the load event of the page waits
	// for it, as for any iframe. A fragment that was destroyed has no document to close anymore.
	parsed
		.catch(rejectLoaded)
		.then(async () => signal.aborted || (await iframeReady).close())
		.catch(rejectLoaded);

	return {
		iframe,
		ready,
		loaded,
		abort: () => fragmentAbortController.abort(FRAGMENT_DESTROYED),
	};
}

/**
 * The reason that the signal of every fragment is aborted with, which the request for the fragment's html and the stream
 * of its response then reject with.
 *
 * It's created once. `abort()` without a reason creates an exception each time, and in Chromium the stack data of that
 * exception keeps the fragments that the app shell removed in the same loop in memory for as long as one of them leaks.
 */
const FRAGMENT_DESTROYED = new DOMException('The web fragment was destroyed.', 'AbortError');

/**
 * Fetches the html of a fragment, and streams it into the fragment's DOM.
 *
 * @param signal aborted when the fragment is destroyed, which ends the request and the stream. Whatever this function
 * reports or rejects with after that is ignored, see `rejectLoaded` in `reframed()`.
 */
async function reframeWithFetch(
	reframedSrc: string,
	options: ReframedOptions,
	iframeReady: Promise<FragmentDocument>,
	reportLoadError: (error: WebFragmentError) => void,
	signal: AbortSignal,
): Promise<void> {
	let reframedHtmlResponse: Response;
	try {
		reframedHtmlResponse = await fetch(reframedSrc, {
			headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', ...options.headers },
			// It has to be an option of the call: WebKit loses the signal of a Request object.
			signal,
		});
	} catch (error) {
		// The fetch rejects on network errors, for example when the device is offline.
		throw new WebFragmentError(`Failed to fetch fragment from ${reframedSrc}`, { cause: error });
	}

	if (reframedHtmlResponse.status !== 200) {
		reportLoadError(
			new WebFragmentError(
				`Failed to fetch fragment from ${reframedSrc} (HTTP Status = ${reframedHtmlResponse.status})`,
			),
		);
	}

	// fetch() follows redirects, so a redirect returned by the fragment endpoint is only visible via response.redirected.
	// WebKit reports redirected: false when a Service Worker answered with the redirect, so compare the URLs too.
	const requestedUrl = new URL(reframedSrc, location.href);
	requestedUrl.hash = '';
	const redirected =
		reframedHtmlResponse.redirected ||
		(reframedHtmlResponse.url !== '' && reframedHtmlResponse.url !== requestedUrl.href);
	const redirect = redirected ? classifyRedirect(reframedHtmlResponse, options.name) : null;

	if (redirect?.leavesFragment && options.bound) {
		// The redirect points to a page that this fragment doesn't serve (e.g. a login page served by the app shell).
		// A bound fragment shares its location with the host, so the host needs to navigate to the redirect target,
		// just like the browser does when a document request is redirected.
		if (import.meta.env.DEV) {
			console.debug('web-fragment redirected outside of the fragment, navigating the host', {
				source: reframedSrc,
				target: redirect.url,
			});
		}
		// We won't render the response, but we read it to the end instead of cancelling it, because a cancelled request
		// shows up as a failed request in devtools. The redirect target is usually a small page, such as a login page.
		await reframedHtmlResponse.arrayBuffer();
		location.replace(redirect.url);
		// the host is navigating away, so this fragment will never be ready
		return new Promise(() => {});
	}

	const reframedHtmlStream = redirect?.leavesFragment
		? stringToStream(
				`error fetching ${reframedSrc}: the fragment endpoint redirected to ${redirect.url}, ` +
					`which is not served by fragment "${options.name}"`,
			)
		: // An error response is rendered as is, like in an <iframe>, so that it looks the same as in a pierced fragment.
			// The error event tells the app about the failure.
			(reframedHtmlResponse.body ?? stringToStream(''));

	// The gateway tells us whether the fragment opted in to exportNamedIframes. Load the code for it in parallel with
	// the iframe, so that named iframes are handled from the first element that's streamed in.
	const root = options.shadowRoot as ReframedShadowRoot;
	const exportNamedIframes = reframedHtmlResponse.headers.get(EXPORT_NAMED_IFRAMES_HEADER);
	if (exportNamedIframes !== null) {
		root[reframedMetadataSymbol].exportNamedIframes = exportNamedIframes === 'true';
	}
	root[reframedMetadataSymbol].nestedIframeLoadTimeout =
		Number(reframedHtmlResponse.headers.get(NESTED_IFRAME_LOAD_TIMEOUT_HEADER)) || undefined;
	const nestedIframesReady = root[reframedMetadataSymbol].exportNamedIframes ? enableNestedIframes(root) : undefined;

	// Wait for both at once, so that a failure to load the code is handled even if the iframe isn't ready yet.
	const [fragmentDocument] = await Promise.all([iframeReady, nestedIframesReady]);

	if (redirect && !redirect.leavesFragment) {
		// Like a browser that follows a redirect, replace the fragment's location with the redirect target,
		// without adding a history entry. We do it via the fragment's own (patched) history so that a bound fragment
		// updates the host's location too, and an unbound fragment updates only its own location.
		const fragmentHistory = fragmentDocument.window.history;
		fragmentHistory.replaceState(fragmentHistory.state, '', redirect.url);
	}

	const input = fragmentDocument.stream();
	try {
		await reframedHtmlStream
			.pipeThrough(new TextDecoderStream())
			.pipeTo(new WritableStream({ write: (chunk) => input.append(chunk) }), { signal });
	} catch (error) {
		// The response can fail after it started, for example when the connection is lost, or when the browser
		// cancels it because the page is navigating away. What was streamed so far stays in the fragment.
		// The stream of a fragment that was destroyed ends here too, and its error is ignored.
		input.abort();
		reportLoadError(new WebFragmentError(`Failed to stream fragment from ${reframedSrc}`, { cause: error }));
	}
	await input.end();
}

/**
 * @returns a promise that resolves once the scripts before the first parser-blocking script ran, to an object with a
 * promise that resolves once the scripts after it ran too (wrapped, so that awaiting the first doesn't await the second)
 */
async function reframeFromTarget(
	source: ShadowRoot,
	iframeReady: Promise<FragmentDocument>,
	signal: AbortSignal,
): Promise<{ scriptsRun: Promise<void> }> {
	const fragmentDocument = await iframeReady;
	const root = source as ReframedShadowRoot;
	if (root[reframedMetadataSymbol].exportNamedIframes) {
		// Named iframes in the pierced html need to be in the document tree before the fragment's scripts run.
		// (When the html is streamed in, they are handled as they are inserted.)
		await enableNestedIframes(root);
	}
	const { nestedIframes } = root[reframedMetadataSymbol];
	return executeScriptsInPiercedFragment(source, fragmentDocument, signal, () => nestedIframes?.projectExisting());
}

/**
 * Determines where a redirected fragment response ended up.
 *
 * The gateway tags every response with the `x-web-fragment-id` header, which tells us whether the redirect target is
 * still served by this fragment, or by the app shell or another fragment. A cross-origin target can't be the fragment's
 * location either.
 */
function classifyRedirect(response: Response, fragmentId: string): { url: string; leavesFragment: boolean } {
	const url = response.url;
	const servedBy = response.headers.get('x-web-fragment-id');
	const leavesFragment =
		new URL(url).origin !== location.origin ||
		(servedBy !== null &&
			!servedBy
				.split(',')
				.map((id) => id.trim())
				.includes(fragmentId));

	return { url, leavesFragment };
}

/**
 * Utility to convert a string to a ReadableStream.
 */
const stringToStream = (str: string): ReadableStream => {
	return new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(str));
			controller.close();
		},
	});
};

type ReframedMetadata = {
	/** The document that the fragment's scripts run in, once it's ready. */
	fragmentDocument?: FragmentDocument;
	iframe: HTMLIFrameElement;
	/**
	 * The fragment's `exportNamedIframes` config, or undefined if it isn't set.
	 */
	exportNamedIframes?: boolean;
	/**
	 * The fragment's `nestedIframeLoadTimeout` config, or undefined if it isn't set.
	 */
	nestedIframeLoadTimeout?: number;
	/**
	 * The named-iframe handling of a fragment that opted in with `exportNamedIframes`, once it's loaded.
	 */
	nestedIframes?: NestedIframes;
};

/**
 * The named-iframe handling of one fragment, see nested-iframes.ts.
 */
export type NestedIframes = {
	/** Replaces the named iframes in a node that's about to be inserted with placeholders. */
	prepare(node: Node): { replacement: Node | null } | null;
	/** Attaches the iframes whose placeholders were just inserted. */
	flush(): void;
	/** Projects the named iframes already in the fragment's DOM, such as those in pierced html. */
	projectExisting(): void;
	/** Re-attaches the iframes after the fragment's host element moved. */
	reattach(): void;
	/** Removes the fragment's iframes when the fragment is destroyed. */
	destroy(): void;
};

/**
 * Loads the named-iframe handling for a fragment that opted in with `exportNamedIframes`.
 * The code is loaded on demand, so that fragments that don't opt in don't download it.
 */
async function enableNestedIframes(root: ReframedShadowRoot): Promise<void> {
	const metadata = root[reframedMetadataSymbol];
	if (metadata.nestedIframes) return;
	const { createNestedIframes } = await import('./nested-iframes');
	metadata.nestedIframes ??= createNestedIframes(root, {
		unpatchedNodeProto,
		getFragmentWindow: (root) => (root as ReframedShadowRoot)[reframedMetadataSymbol]?.iframe.contentWindow,
	});
}

/**
 * Re-attaches the named iframes of a fragment after its host element moved, for example when a pierced fragment is
 * portaled into its `<web-fragment>`.
 */
export function reattachNestedIframes(root: ShadowRoot) {
	(root as ReframedShadowRoot)[reframedMetadataSymbol]?.nestedIframes?.reattach();
}

export const reframedMetadataSymbol = Symbol('reframed:metadata');

export type ReframedShadowRoot = ShadowRoot & {
	[reframedMetadataSymbol]: ReframedMetadata;
};

const nativeAddEventListener = EventTarget.prototype.addEventListener;

/**
 * Makes `navigation.activation.entry` the current history entry, like in a document that just loaded.
 *
 * Removing the marker with `history.replaceState()` replaced the entry that the iframe was loaded with. Without this, the
 * fragment would get that old entry, whose url still has the marker.
 */
function updateNavigationActivation(iframeWindow: Window) {
	const navigation = (iframeWindow as Window & { navigation?: Navigation }).navigation;
	if (!navigation?.activation) return;

	const { activation, currentEntry } = navigation;
	// Patch the prototype rather than the object: WebKit can garbage collect the object while nothing refers to it, and
	// then creates a new one without our property. The getter also keeps the object alive.
	const activationProto = Object.getPrototypeOf(activation);
	const entry = Object.getOwnPropertyDescriptor(activationProto, 'entry')!;
	Object.defineProperty(activationProto, 'entry', {
		...entry,
		get(this: NavigationActivation) {
			return this === activation ? currentEntry : entry.get!.call(this);
		},
	});
}

/**
 * Marks the navigations that the fragment starts in reframed's iframe, such as `location.reload()` or
 * `location.href = '/other'`, so that the gateway keeps serving the reframed stub to the iframe, instead of loading the
 * fragment's page and running its scripts in the hidden iframe. The load handler in reframed() then reloads the
 * fragment or navigates the host.
 *
 * Navigations that the fragment handles or cancels in its own `navigate` listeners, as a client-side router does, are
 * left alone, and those listeners never see the marker.
 *
 * This needs the Navigation API. In browsers without it, such a navigation loads the fragment's page into the hidden
 * iframe before reframed handles it.
 */
function keepReframedIframeMarkerOnNavigations(iframeWindow: Window) {
	const navigation = (iframeWindow as Window & { navigation?: Navigation }).navigation;
	if (!navigation) return;

	// Whether a navigation was intercepted can't be read from its event, so keep track of it.
	const interceptedEvents = new WeakSet<NavigateEvent>();
	const navigateEventProto = (iframeWindow as Window & typeof globalThis).NavigateEvent.prototype;
	const nativeIntercept = navigateEventProto.intercept;
	navigateEventProto.intercept = function intercept(...args) {
		nativeIntercept.apply(this, args);
		interceptedEvents.add(this);
	};

	let lastCancelledEvent: NavigateEvent | undefined;

	const markNavigation = (event: NavigateEvent) => {
		if (
			event.defaultPrevented ||
			interceptedEvents.has(event) ||
			!event.cancelable ||
			event.destination.sameDocument ||
			event.navigationType === 'traverse' ||
			event.downloadRequest !== null ||
			event.formData !== null
		) {
			return;
		}

		const destination = new URL(event.destination.url);
		// Only http(s) urls go to the gateway. The origin check below isn't enough, because a blob: url has the origin of
		// the page that created it, and adding the marker would make it invalid.
		if (destination.protocol !== 'http:' && destination.protocol !== 'https:') return;
		if (destination.origin !== iframeWindow.location.origin || hasReframedIframeMarker(destination)) return;

		event.preventDefault();
		// The fragment didn't cancel this navigation, so its event must not look cancelled to the fragment.
		Object.defineProperty(event, 'defaultPrevented', { get: () => false, configurable: true });
		lastCancelledEvent = event;
		const markedDestination = addReframedIframeMarker(destination);
		if (event.navigationType === 'push') {
			iframeWindow.location.assign(markedDestination);
		} else {
			iframeWindow.location.replace(markedDestination);
		}
	};

	// markNavigation has to run after all of the fragment's listeners, to know whether they handled the navigation. So
	// whenever the fragment registers one, add a new listener for markNavigation behind it. The previous one can't be
	// removed right away: if a navigation is being dispatched, that one still has to handle it.
	// The fragment can patch the methods of EventTarget, as zone.js does, so use the native ones for our own listeners.
	const addListener = navigation.addEventListener.bind(navigation);
	const removeListener = navigation.removeEventListener.bind(navigation);
	type NavigateListener = (event: NavigateEvent) => void;
	const lastListeners = new WeakMap<NavigateEvent, NavigateListener>();
	const staleListeners = new Set<NavigateListener>();
	let lastListener: NavigateListener | undefined;

	const addLastListener = () => {
		if (lastListener) staleListeners.add(lastListener);
		const listener: NavigateListener = (event) => {
			if (lastListeners.get(event) === listener) markNavigation(event);
		};
		lastListener = listener;
		addListener('navigate', listener);
	};

	// This listener runs before all listeners of the fragment: capture listeners run first, and it's the first of them.
	addListener(
		'navigate',
		(event) => {
			if (hasReframedIframeMarker(event.destination.url)) {
				// our own navigation from markNavigation, which the fragment's listeners already saw without the marker
				event.stopImmediatePropagation();
				return;
			}
			lastListeners.set(event, lastListener!);
			staleListeners.forEach((listener) => removeListener('navigate', listener));
			staleListeners.clear();
		},
		{ capture: true },
	);
	addLastListener();

	// The browser reports the navigation that markNavigation cancels as failed, but for the fragment it goes on.
	addListener(
		'navigateerror',
		(event) => {
			if (lastCancelledEvent && event.error === lastCancelledEvent.signal.reason) event.stopImmediatePropagation();
		},
		{ capture: true },
	);

	const navigationProto = Object.getPrototypeOf(navigation) as Navigation;
	const onnavigate = Object.getOwnPropertyDescriptor(navigationProto, 'onnavigate')!;
	Object.defineProperties(navigation, {
		addEventListener: {
			value: function addEventListener(...args: Parameters<Navigation['addEventListener']>) {
				// look the method up on every call, because the fragment can patch it
				navigationProto.addEventListener.apply(navigation, args);
				if (args[0] === 'navigate') addLastListener();
			},
			writable: true,
			configurable: true,
		},
		onnavigate: {
			get: () => onnavigate.get!.call(navigation),
			set: (handler: Navigation['onnavigate']) => {
				onnavigate.set!.call(navigation, handler);
				addLastListener();
			},
			enumerable: true,
			configurable: true,
		},
	});
}

/**
 * Returns true if the iframe loaded a same-origin document whose url doesn't carry the reframed iframe marker.
 */
function isUnmarkedSameOriginDocument(iframe: HTMLIFrameElement): boolean {
	try {
		const href = iframe.contentWindow?.location.href;
		return (
			!!iframe.contentDocument && !!href && new URL(href).origin === location.origin && !hasReframedIframeMarker(href)
		);
	} catch {
		// a cross-origin document, such as the error page of a response with X-Frame-Options: deny
		return false;
	}
}
