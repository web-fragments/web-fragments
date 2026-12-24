import writableDOM from 'writable-dom';
import { initializeIFrameContext } from './iframe-patches';
import { initializeMainContext, unpatchedNodeProto } from './main-patches';
import {
	executeDeferredScripts,
	executeScriptsInPiercedFragment,
	isParserBlockingScript,
	markParserInserted,
	startParsing,
} from './script-execution';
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
	headers?: HeadersInit;
	name: string;
	/**
	 * Whether named iframes of the fragment become frames of the main window (`exportNamedIframes` in the gateway's
	 * fragment config). For a fetched fragment, the gateway's response header decides instead.
	 */
	exportNamedIframes?: boolean;
};

/**
 * Response header with which the gateway tells the browser the fragment's `exportNamedIframes` config.
 */
export const EXPORT_NAMED_IFRAMES_HEADER = 'x-web-fragment-export-named-iframes';

/**
 * Creates a new reframed context for a fragment that virtualizes the DOM and browser APIs using a monkey-patched hidden iframe.
 *
 * The fragment will be initialized by fetching the initial html from `reframedSrc` unless `options.pierced` is set to true in which case `option.shadowRoot` will be used to initialize the fragment.
 *
 * The window.location in the reframed context is always initialized to `reframedSrc`.
 *
 * @param reframedSrc source url of the reframed context
 * @param options options to configure the reframed context
 * @returns the iframe, a promise that resolves when the fragment is ready (a pierced fragment can be portaled from then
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
	initializeMainContext(options.bound);

	const wfDocumentElement = options.wfDocumentElement;

	import.meta.env.DEV && console.debug('web-fragment init', { source: reframedSrc, pierced: options.pierced });

	// Abort controller used to remove any event listeners that the fragment registered on the host context
	// when the fragment is destroyed. It is created eagerly so that the host can abort it even before the
	// iframe has loaded.
	const fragmentAbortController = new AbortController();

	/**
	 * Create the iframe that we'll use to load scripts into, but hide it from the viewport.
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
		iframeDocumentReadyState: 'loading',
		iframe,
	};

	const reframedShadowRoot = Object.assign(options.shadowRoot, {
		[reframedMetadataSymbol]: reframeMetadata,
	});

	reframeMetadata.exportNamedIframes = options.exportNamedIframes;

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
	let { promise: iframeReady, resolve: resolveIframeReady } = Promise.withResolvers<HTMLIFrameElement>();

	/**
	 * Settles once the fragment finished loading (resolves right after the fragment's own window load event)
	 * or failed to load (rejects with the reason). The host turns this into load and error events.
	 * Only the first outcome counts: for example a fragment that failed to fetch still goes through its init.
	 */
	const { promise: loaded, resolve: resolveLoaded, reject: rejectLoaded } = Promise.withResolvers<void>();
	// The caller decides whether and how to report the failure, so don't let it surface as an unhandled rejection.
	loaded.catch(() => {});

	let alreadyLoaded = false;
	let markedReloadAttempted = false;
	let pendingHardNavigationHref: string | null = null;

	iframe.addEventListener('load', () => {
		if (alreadyLoaded) {
			// iframe reload detected!
			// this means that the fragment app attempted to reload or hard navigate to a different url

			// The fragment's JS context is gone, so remove the listeners it registered on the main window and document.
			// We don't rely on the iframe's "unload" event for this, because Chromium blocks it.
			fragmentAbortController.abort();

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

		// see web.ts, section "Handle IFrame request from reframed" for more details

		if (!loadedStub) {
			// TODO: make this a warning and only later an error
			const initError = new WebFragmentError(
				`Reframed IFrame init error!\n` +
					`IFrame loaded unexpected content for ${new URL(reframedSrc, location.href).href}!\n` +
					`Expected document title to be "Web Fragments: reframed" but was "${iframe.contentDocument?.title}"\n` +
					`Ensure that the Web Fragment gateway contains a fragment registration with "routePatterns" matching path: ${new URL(reframedSrc, location.href).pathname}` +
					(!iframe.contentDocument
						? '\nAdditionally, ensure that the iframe response is not delivered with the "X-Frame-Options" response header set to "deny".'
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
		keepReframedIframeMarkerOnNavigations(iframeWindow);

		initializeIFrameContext(iframe, reframedShadowRoot, wfDocumentElement, options.bound, fragmentAbortController);
		startParsing(iframe.contentDocument!);
		resolveIframeReady(iframe);
	});

	let reframingDone: Promise<void>;
	let ready: Promise<void>;

	if (options.pierced) {
		const reframing = reframeFromTarget(reframedShadowRoot, iframeReady);
		reframingDone = reframing.then(({ scriptsRun }) => scriptsRun);
		// Don't make portaling wait for parser-blocking scripts, which can take long to load.
		ready = reframing.then(() => {});
		ready.catch(() => {}); // reported via reframingDone
	} else {
		reframingDone = reframeWithFetch(reframedSrc, options, iframeReady, rejectLoaded);
		ready = reframingDone;
	}

	const parsed = reframingDone.then(() => {
		// The fragment's html has been parsed.
		reframedShadowRoot[reframedMetadataSymbol].iframeDocumentReadyState = 'interactive';
		wfDocumentElement.dispatchEvent(
			new Event('readystatechange', {
				bubbles: false,
				cancelable: false,
			}),
		);
	});

	parsed
		.then(async () => {
			// Like the browser, run the module and defer scripts of the fragment's html, and only then fire DOMContentLoaded.
			await executeDeferredScripts(iframe.contentDocument!);

			wfDocumentElement.dispatchEvent(
				new Event('DOMContentLoaded', {
					bubbles: true,
					cancelable: false,
				}),
			);

			// In order to fire window.load event we need to wait for all the images to load.
			// By now all styles and scripts have loaded, so images are the main kind of resources to wait for.
			// Other kind of resources should be rare, and we can add them as we discover them causing the event to fire too early.
			await allImagesLoaded(wfDocumentElement);

			// Wrap the event into a task so we don't execute too early in case there are no images.
			setTimeout(() => {
				reframedShadowRoot[reframedMetadataSymbol].iframeDocumentReadyState = 'complete';
				wfDocumentElement.dispatchEvent(
					new Event('readystatechange', {
						bubbles: false,
						cancelable: false,
					}),
				);
				iframe.contentWindow?.dispatchEvent(
					new Event('load', {
						bubbles: false,
						cancelable: false,
					}),
				);

				import.meta.env.DEV &&
					console.debug('web-fragment loaded', {
						source: reframedSrc,
						shadowRoot: reframedShadowRoot,
					});

				resolveLoaded();
			});
		})
		.catch(rejectLoaded);

	return {
		iframe,
		ready,
		loaded,
		abort: () => fragmentAbortController.abort(),
	};
}

async function reframeWithFetch(
	reframedSrc: string,
	options: ReframedOptions,
	iframeReady: Promise<HTMLIFrameElement>,
	reportLoadError: (error: WebFragmentError) => void,
): Promise<void> {
	let reframedHtmlResponse: Response;
	try {
		reframedHtmlResponse = await fetch(reframedSrc, {
			headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', ...options.headers },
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
		import.meta.env.DEV &&
			console.debug('web-fragment redirected outside of the fragment, navigating the host', {
				source: reframedSrc,
				target: redirect.url,
			});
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
		: reframedHtmlResponse.status === 200
			? reframedHtmlResponse.body!
			: stringToStream(
					`error fetching ${reframedSrc} (HTTP Status = ${
						reframedHtmlResponse.status
					})<hr>${await reframedHtmlResponse.text()}`,
				);

	// The gateway tells us whether the fragment opted in to exportNamedIframes. Load the code for it in parallel with
	// the iframe, so that named iframes are handled from the first element that's streamed in.
	const root = options.shadowRoot as ReframedShadowRoot;
	const exportNamedIframes = reframedHtmlResponse.headers.get(EXPORT_NAMED_IFRAMES_HEADER);
	if (exportNamedIframes !== null) {
		root[reframedMetadataSymbol].exportNamedIframes = exportNamedIframes === 'true';
	}
	const nestedIframesReady = root[reframedMetadataSymbol].exportNamedIframes ? enableNestedIframes(root) : undefined;

	const { promise, resolve } = Promise.withResolvers<void>();

	iframeReady.then(async (iframe) => {
		await nestedIframesReady;

		if (redirect && !redirect.leavesFragment) {
			// Like a browser that follows a redirect, replace the fragment's location with the redirect target,
			// without adding a history entry. We do it via the fragment's own (patched) history so that a bound fragment
			// updates the host's location too, and an unbound fragment updates only its own location.
			const fragmentHistory = iframe.contentWindow!.history;
			fragmentHistory.replaceState(fragmentHistory.state, '', redirect.url);
		}

		reframedHtmlStream
			.pipeThrough(new TextDecoderStream())
			.pipeTo(createWritableDOMStream(options.wfDocumentElement))
			.catch((error) => {
				// The response can fail after it started, for example when the connection is lost, or when the browser
				// cancels it because the page is navigating away. What was streamed so far stays in the fragment.
				reportLoadError(new WebFragmentError(`Failed to stream fragment from ${reframedSrc}`, { cause: error }));
			})
			.finally(() => {
				resolve();
			});
	});

	return promise;
}

/**
 * @returns a promise that resolves once the scripts before the first parser-blocking script ran, to an object with a
 * promise that resolves once the scripts after it ran too (wrapped, so that awaiting the first doesn't await the second)
 */
async function reframeFromTarget(
	source: ShadowRoot,
	iframeReady: Promise<HTMLIFrameElement>,
): Promise<{ scriptsRun: Promise<void> }> {
	const iframe = await iframeReady;
	const root = source as ReframedShadowRoot;
	if (root[reframedMetadataSymbol].exportNamedIframes) {
		// Named iframes in the pierced html need to be in the document tree before the fragment's scripts run.
		// (When the html is streamed in, they are handled as they are inserted.)
		await enableNestedIframes(root);
		root[reframedMetadataSymbol].nestedIframes!.projectExisting();
	}
	return { scriptsRun: executeScriptsInPiercedFragment(source, iframe) };
}

/**
 * Creates a writable-dom stream that streams html into `target`.
 *
 * writable-dom creates the streamed nodes via `target.ownerDocument`. Within the reframed DOM, `ownerDocument` is
 * patched to return the iframe document, which would create the nodes in the iframe's JS realm. We want the nodes to
 * be created by the main document (just like any other node in the reframed DOM), so we temporarily shadow the patched
 * getter while writable-dom initializes.
 *
 * writable-dom creates every node of the streamed html with `ownerDocument.importNode()`, so we also mark the scripts it
 * creates as part of the fragment's html, which tells them apart from scripts that the fragment's code inserts.
 */
function createWritableDOMStream(target: HTMLElement): WritableStream<string> {
	let aborted = false;

	const owner = new Proxy(document, {
		get(document, property) {
			if (property === 'importNode') {
				return (node: Node, deep?: boolean) => {
					const importedNode = document.importNode(node, deep);
					if (importedNode instanceof HTMLScriptElement) {
						markParserInserted(importedNode);
						if (isParserBlockingScript(importedNode)) {
							continueStreamAfterRemoved(importedNode, () => aborted);
						} else {
							continueStreamAfter(importedNode);
						}
					}
					return importedNode;
				};
			}
			const value = Reflect.get(document, property, document);
			return typeof value === 'function' ? value.bind(document) : value;
		},
	});
	Object.defineProperty(target, 'ownerDocument', { value: owner, configurable: true });
	let writer: ReturnType<typeof writableDOM>;
	try {
		writer = writableDOM(target);
	} finally {
		Reflect.deleteProperty(target, 'ownerDocument');
	}

	return new WritableStream({
		write: (chunk) => writer.write(chunk),
		close: () => writer.close(),
		abort(reason) {
			aborted = true;
			writer.abort(reason);
		},
	});
}

/**
 * Makes writable-dom go on with the html after a script, instead of waiting for the script to load.
 *
 * writable-dom waits for every `<script src>` without `async`, `defer`, `nomodule` or an exact `type="module"`. That
 * includes scripts that the browser's parser doesn't wait for: data blocks such as `type="text/plain"`, which never
 * load, and module scripts whose type is written differently, which run only once all the html has been parsed. Waiting
 * for those would stop the stream forever.
 *
 * writable-dom reads `noModule` of every external script once, right after it created it, to decide whether to wait.
 * So we answer `true` to that one read, after which the script has its native `noModule` again.
 *
 * Drop this override when updating to a writable-dom release that includes
 * https://github.com/marko-js/writable-dom/pull/23. It waits only for the scripts that the parser waits for, and no
 * longer reads `noModule` of the others, so the fragment's code would get the `true` instead.
 */
function continueStreamAfter(script: HTMLScriptElement) {
	if (!script.src) return;
	Object.defineProperty(script, 'noModule', {
		configurable: true,
		get() {
			Reflect.deleteProperty(script, 'noModule');
			return true;
		},
	});
}

/**
 * Makes writable-dom go on with the html after a parser-blocking script that isn't in the DOM anymore once it has loaded
 * or failed to load, for example because it ran `document.currentScript.remove()`. The browser's html parser goes on too.
 *
 * writable-dom goes on only if the script still has a parent, because it removes the script itself to stop when the
 * stream is aborted. It reads `parentNode` once, in its own load and error handlers. Our listeners run right before
 * those, because we add them before writable-dom gets the script. So unless the stream was aborted, we answer that one
 * read with a node, after which the script has its native `parentNode` again.
 *
 * Drop this override when updating to a writable-dom release that includes
 * https://github.com/marko-js/writable-dom/pull/23. It goes on after removed scripts, and no longer reads `parentNode`,
 * so the fragment's code would get our answer instead.
 */
function continueStreamAfterRemoved(script: HTMLScriptElement, isAborted: () => boolean) {
	const answerParentNodeOnce = () => {
		if (script.parentNode || isAborted()) return;
		Object.defineProperty(script, 'parentNode', {
			configurable: true,
			get() {
				Reflect.deleteProperty(script, 'parentNode');
				return document;
			},
		});
	};
	script.addEventListener('load', answerParentNodeOnce, { once: true });
	script.addEventListener('error', answerParentNodeOnce, { once: true });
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
	/**
	 * Indicates what the value the iframe's document readyState should be.
	 *
	 * Note that we can't simply monkey patch this to the main document (since the iframe needs to have its own behavior regarding this state),
	 * so we need to directly manage this state ourselves.
	 */
	iframeDocumentReadyState: DocumentReadyState;
	iframe: HTMLIFrameElement;
	/**
	 * The fragment's `exportNamedIframes` config, or undefined if it isn't set.
	 */
	exportNamedIframes?: boolean;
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

/**
 * Returns a promise indicated when all images in the shadow root have loaded.
 */
function allImagesLoaded(wfDocumentElement: HTMLElement): Promise<void> {
	const images = wfDocumentElement.querySelectorAll('img');
	if (images.length === 0) {
		return Promise.resolve();
	}

	const imagePromises = [...images].map((image) => {
		return new Promise<void>((resolve) => {
			if (image.complete) {
				// if the image is already loaded, resolve immediately
				resolve();
			} else {
				// otherwise register load and error listeners
				image.addEventListener('load', () => resolve());
				image.addEventListener('error', () => resolve());
			}
		});
	});

	return Promise.all(imagePromises).then(() => {});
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
		if (destination.origin !== iframeWindow.location.origin || hasReframedIframeMarker(destination)) return;

		event.preventDefault();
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
