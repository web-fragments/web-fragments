import writableDOM from 'writable-dom';
import { initializeIFrameContext } from './iframe-patches';
import { heldBackNestedIframesLoaded } from './held-back-nested-iframes';
import { initializeMainContext, unpatchedNodeProto } from './main-patches';
import {
	executeDeferredScripts,
	executeScriptsInPiercedFragment,
	getInertElements,
	isParserBlockingScript,
	markParserInserted,
	startParsing,
} from './script-execution';
import {
	createNavigationStateSaver,
	createUnboundHistory,
	recordNavigation,
	type UnboundNavigation,
	type UnboundNavigationType,
} from './unbound-history';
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
	/** Set if an unbound fragment navigated here from another document. */
	navigation?: UnboundNavigation;
	/** Called when an unbound fragment left its document. Its new page has to be loaded with a new reframed context. */
	onNavigated?: (navigation: UnboundNavigation) => void;
	/** Called when an unbound fragment left its document for a page that can't be shown as this fragment. */
	onNavigationFailed?: (error: WebFragmentError) => void;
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

	const unboundHistory = options.navigation?.history ?? createUnboundHistory(new URL(reframedSrc, location.href).href);
	let unboundNavigationType: UnboundNavigationType | undefined;

	const navigateUnbound = (url: string) => {
		// if this page didn't answer yet, the page before it tells which fragment this is
		const servedBy = reframeMetadata.servedBy ?? options.navigation?.servedBy ?? null;
		options.onNavigated?.({ url, history: unboundHistory, servedBy });
	};

	const loadUnboundNavigation = () => {
		const href = getSameOriginUrl(iframe);
		const url = href && removeReframedIframeMarker(href);
		let error: WebFragmentError | undefined;
		if (!url) {
			error = new WebFragmentError(
				`Fragment "${options.name}" navigated to a page of another origin, which can't be shown as a fragment`,
			);
		} else if (hasReframedIframeMarker(href) && !hasLoadedStub(iframe)) {
			// the gateway serves the stub for every marked url that belongs to a fragment
			error = createNotServedError(url, options.name);
		} else {
			const { navigation } = iframe.contentWindow as Window & Partial<typeof globalThis>;
			recordNavigation(unboundHistory, url, unboundNavigationType, navigation?.currentEntry?.getState());
			navigateUnbound(url);
			return;
		}
		iframe.remove();
		wfDocumentElement.textContent = error.message;
		options.onNavigationFailed?.(error);
	};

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
				// An unbound fragment has a location of its own, so it loads the new page in place, like an iframe.
				// Do it in a new task: WebKit cancels the iframe's request if the iframe is removed during its load event.
				setTimeout(() => {
					if (iframe.isConnected) loadUnboundNavigation();
				});
			}
			return;
		}

		// When the user goes back to the host page, Safari can load a recreated iframe from the url in its session
		// history instead of from iframe[src] (see the Safari workaround above). That url doesn't carry the marker, since
		// reframed removes it, so the gateway serves the fragment's page instead of the stub. Load the stub once more.
		const loadedStub = hasLoadedStub(iframe);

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
			// an unbound fragment that reloaded, or went back or forward to this page, gets the state of its history entry
			options.bound ? iframeWindow.history.state : unboundHistory.entries[unboundHistory.cursor].state,
			'',
			removeReframedIframeMarker(iframeWindow.location.href),
		);
		updateNavigationActivation(iframeWindow);
		const saveNavigationState = createNavigationStateSaver(iframeWindow, unboundHistory);
		if (!options.bound) {
			const { navigation } = iframeWindow as Window & Partial<typeof globalThis>;
			const { navigationState } = unboundHistory.entries[unboundHistory.cursor];
			if (navigationState !== undefined) navigation?.updateCurrentEntry({ state: navigationState });
		}
		keepReframedIframeMarkerOnNavigations(iframeWindow, options.bound, (type) => {
			if (!options.bound) saveNavigationState();
			unboundNavigationType = type;
		});

		initializeIFrameContext(
			iframe,
			reframedShadowRoot,
			wfDocumentElement,
			options.bound,
			fragmentAbortController,
			options.name,
			options.bound
				? undefined
				: {
						history: unboundHistory,
						saveNavigationState,
						loadCurrentEntry: () => navigateUnbound(unboundHistory.entries[unboundHistory.cursor].url),
					},
		);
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
			await heldBackNestedIframesLoaded(reframedShadowRoot, fragmentAbortController.signal);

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

				if (import.meta.env.DEV) {
					console.debug('web-fragment loaded', {
						source: reframedSrc,
						shadowRoot: reframedShadowRoot,
					});
				}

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

	const root = options.shadowRoot as ReframedShadowRoot;
	const servedBy = reframedHtmlResponse.headers.get('x-web-fragment-id');
	root[reframedMetadataSymbol].servedBy = servedBy;
	// An unbound fragment can navigate to a page of another fragment. Compare with the fragment that served the previous
	// page, because the gateway can serve a fragment under another id than the element has.
	if (options.navigation?.servedBy && servedBy && servedBy !== options.navigation.servedBy) {
		const error = createNotServedError(requestedUrlWithoutHash(reframedSrc), options.name);
		// read the response to the end, because a cancelled request shows up as a failed request in devtools
		await reframedHtmlResponse.arrayBuffer().catch(() => {});
		reportLoadError(error);
		options.wfDocumentElement.textContent = error.message;
		throw error;
	}

	// fetch() follows redirects, so a redirect returned by the fragment endpoint is only visible via response.redirected.
	// WebKit reports redirected: false when a Service Worker answered with the redirect, so compare the URLs too.
	const requestedUrl = requestedUrlWithoutHash(reframedSrc);
	const redirected =
		reframedHtmlResponse.redirected || (reframedHtmlResponse.url !== '' && reframedHtmlResponse.url !== requestedUrl);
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
	const exportNamedIframes = reframedHtmlResponse.headers.get(EXPORT_NAMED_IFRAMES_HEADER);
	if (exportNamedIframes !== null) {
		root[reframedMetadataSymbol].exportNamedIframes = exportNamedIframes === 'true';
	}
	const nestedIframesReady = root[reframedMetadataSymbol].exportNamedIframes ? enableNestedIframes(root) : undefined;

	// Wait for both at once, so that a failure to load the code is handled even if the iframe isn't ready yet.
	const [iframe] = await Promise.all([iframeReady, nestedIframesReady]);

	if (redirect && !redirect.leavesFragment) {
		// Like a browser that follows a redirect, replace the fragment's location with the redirect target,
		// without adding a history entry. We do it via the fragment's own (patched) history so that a bound fragment
		// updates the host's location too, and an unbound fragment updates only its own location.
		const fragmentHistory = iframe.contentWindow!.history;
		fragmentHistory.replaceState(fragmentHistory.state, '', redirect.url);
	}

	try {
		await reframedHtmlStream
			.pipeThrough(new TextDecoderStream())
			.pipeTo(createWritableDOMStream(options.wfDocumentElement));
	} catch (error) {
		// The response can fail after it started, for example when the connection is lost, or when the browser
		// cancels it because the page is navigating away. What was streamed so far stays in the fragment.
		reportLoadError(new WebFragmentError(`Failed to stream fragment from ${reframedSrc}`, { cause: error }));
	}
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
	let inertElements = getInertElements(source);
	if (root[reframedMetadataSymbol].exportNamedIframes) {
		// Named iframes in the pierced html need to be in the document tree before the fragment's scripts run.
		// (When the html is streamed in, they are handled as they are inserted.)
		await enableNestedIframes(root);
		// this moves the named iframes out of the shadow root, so look for the held back ones first
		inertElements = getInertElements(source);
		root[reframedMetadataSymbol].nestedIframes!.projectExisting();
	}
	return { scriptsRun: executeScriptsInPiercedFragment(source, iframe, inertElements) };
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
					} else if (importedNode instanceof HTMLLinkElement) {
						continueStreamAfterStylesheet(importedNode, target, () => aborted);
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
	const answerParentNode = () => {
		if (!script.parentNode && !isAborted()) answerParentNodeOnce(script);
	};
	script.addEventListener('load', answerParentNode, { once: true });
	script.addEventListener('error', answerParentNode, { once: true });
}

/**
 * Makes writable-dom go on with the html after a stylesheet when it has loaded or failed to load, or when the browser
 * won't load it, whichever comes first. After that, the stylesheet can't make writable-dom go on again.
 *
 * writable-dom waits for the load or error event of a stylesheet, but browsers fire neither for a stylesheet that isn't
 * in the DOM anymore, or that they don't load, for example because it's disabled (see `isLoadableStylesheet()`). So we
 * watch the fragment's DOM while writable-dom waits, and when there is nothing left to wait for, we call writable-dom's
 * handler ourselves. We don't dispatch an event, because the fragment's code would see it.
 *
 * A stylesheet that is only moved loads again in its new place, so writable-dom keeps waiting for it.
 *
 * writable-dom sets `onload` and `onerror`, and never clears them. The fragment's code can replace them, which stops the
 * stream, and if the stylesheet loads again later, they end the wait for the next stylesheet, or resume an aborted
 * stream. So we take the handler off the stylesheet, and call it from our own listeners, which we remove afterwards.
 *
 * When updating to a writable-dom release that includes https://github.com/marko-js/writable-dom/pull/23, keep this
 * override, but drop its call to `answerParentNodeOnce()`. That release goes on without reading `parentNode`, so the
 * fragment's code would get our answer instead. It still waits for stylesheets that are removed or never load, so drop
 * the whole override only when writable-dom handles those too.
 */
function continueStreamAfterStylesheet(link: HTMLLinkElement, target: HTMLElement, isAborted: () => boolean) {
	// writable-dom doesn't wait for other links
	if (link.rel !== 'stylesheet' || (link.media && !matchMedia(link.media).matches)) return;

	let continueStream: () => void;
	let waiting = true;

	const stopWaiting = () => {
		if (!waiting) return;
		waiting = false;
		observer.disconnect();
		link.removeEventListener('load', stopWaiting);
		link.removeEventListener('error', stopWaiting);

		// writable-dom removes the stylesheet itself when the stream is aborted
		if (isAborted()) return;
		// writable-dom goes on only if the stylesheet has a parent
		if (!link.parentNode) answerParentNodeOnce(link);
		continueStream();
	};
	const stopWaitingIfNotLoading = () => {
		if (!target.contains(link) || !isLoadableStylesheet(link)) stopWaiting();
	};
	const observer = new MutationObserver(stopWaitingIfNotLoading);

	// writable-dom sets the same function as onerror and then as onload, right before it inserts the stylesheet. We take
	// it at that moment, because inserting the stylesheet can already run code that replaces the handlers or removes the
	// stylesheet, such as the connectedCallback() of a custom element.
	Object.defineProperty(link, 'onload', {
		configurable: true,
		set(handler: () => void) {
			Reflect.deleteProperty(link, 'onload');
			continueStream = handler;
			link.onload = link.onerror = null;
			link.addEventListener('load', stopWaiting);
			link.addEventListener('error', stopWaiting);

			observer.observe(target, {
				childList: true,
				subtree: true,
				attributeFilter: ['disabled', 'href', 'rel', 'type'],
			});
			// The observer doesn't see a stylesheet that is inserted into an element that was already removed, or one that
			// the browser doesn't load in the first place.
			queueMicrotask(stopWaitingIfNotLoading);
		},
	});
}

/**
 * @returns whether browsers load the stylesheet, and fire its load or error event, while it's in the DOM
 */
function isLoadableStylesheet(link: HTMLLinkElement) {
	const type = link.getAttribute('type');
	return (
		link.relList.contains('stylesheet') &&
		!link.disabled &&
		// `href` is the url of the document if the attribute is empty, and the attribute's value if it isn't a valid url
		!!link.getAttribute('href')?.trim() &&
		URL.canParse(link.href) &&
		// WebKit doesn't load a stylesheet with an empty type
		(type === null || /^\s*text\/css\s*(;|$)/i.test(type))
	);
}

/**
 * Answers the next read of the element's `parentNode` with a node, after which it has its native `parentNode` again.
 */
function answerParentNodeOnce(element: HTMLElement) {
	Object.defineProperty(element, 'parentNode', {
		configurable: true,
		get() {
			Reflect.deleteProperty(element, 'parentNode');
			return document;
		},
	});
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
	 * The `x-web-fragment-id` response header of the fragment's page.
	 */
	servedBy?: string | null;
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
 * Marking a navigation means cancelling it and starting it again with the marker in its url. The browser rejects the
 * promises of a cancelled `navigation.navigate()` or `navigation.reload()`, so the fragment gets the promises of the
 * restarted navigation instead: like on any page, they stay pending while the browser leaves the document.
 *
 * This needs the Navigation API. In browsers without it, such a navigation loads the fragment's page into the hidden
 * iframe before reframed handles it.
 */
function keepReframedIframeMarkerOnNavigations(
	iframeWindow: Window,
	bound: boolean,
	onRestart: (type: UnboundNavigationType) => void,
) {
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

	const navigationProto = Object.getPrototypeOf(navigation) as Navigation;
	const { navigate: nativeNavigate, reload: nativeReload } = navigationProto;

	let lastCancelledEvent: NavigateEvent | undefined;

	// The call of navigate() or reload() that is running, with its event and the result of the restarted navigation.
	type NavigationCall = { event?: NavigateEvent; restarted?: NavigationResult };
	let currentCall: NavigationCall | undefined;
	/** Whether markNavigation is starting a navigation right now, which dispatches its event synchronously. */
	let restarting = false;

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
		const sameOrigin = destination.origin === iframeWindow.location.origin;
		// Only same-origin urls get the marker. An unbound fragment's navigation to another origin is restarted too, just to
		// keep it out of the page's history, see below.
		if (sameOrigin ? hasReframedIframeMarker(destination) : bound || event.navigationType !== 'push') return;

		event.preventDefault();
		// The fragment didn't cancel this navigation, so its event must not look cancelled to the fragment.
		Object.defineProperty(event, 'defaultPrevented', { get: () => false, configurable: true });
		lastCancelledEvent = event;
		onRestart(event.navigationType);
		restarting = true;
		let restarted: NavigationResult;
		try {
			restarted = nativeNavigate.call(
				navigation,
				sameOrigin ? addReframedIframeMarker(destination) : destination.href,
				{
					// The iframe of an unbound fragment is about to be replaced, so don't add an entry to the page's history for it.
					history: bound && event.navigationType === 'push' ? 'push' : 'replace',
					state: event.destination.getState(),
				},
			);
		} finally {
			restarting = false;
		}
		if (currentCall?.event === event) {
			currentCall.restarted = restarted;
		} else {
			// started without the Navigation API, for example with `location.href = '/other'`, so nobody gets the promises
			ignoreRejections(restarted);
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
			if (restarting || hasReframedIframeMarker(event.destination.url)) {
				// our own navigation from markNavigation, which the fragment's listeners already saw without the marker
				event.stopImmediatePropagation();
				return;
			}
			// The first event during a call of navigate() or reload() is its own. Listeners can start more navigations.
			if (currentCall) currentCall.event ??= event;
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

	const returnRestarted = (callNative: () => NavigationResult): NavigationResult => {
		const call: NavigationCall = {};
		const outerCall = currentCall;
		currentCall = call;
		try {
			const result = callNative();
			if (!call.restarted) return result;
			// the fragment never gets the promises of the cancelled navigation, so it can't handle their rejection
			ignoreRejections(result);
			return call.restarted;
		} finally {
			currentCall = outerCall;
		}
	};

	// Patch the prototype, where the browser defines these methods, so that the fragment can patch them there too.
	navigationProto.navigate = function navigate(...args) {
		return returnRestarted(() => nativeNavigate.apply(this, args));
	};
	navigationProto.reload = function reload(...args) {
		return returnRestarted(() => nativeReload.apply(this, args));
	};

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

function ignoreRejections({ committed, finished }: NavigationResult) {
	committed?.catch(() => {});
	finished?.catch(() => {});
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

/**
 * Returns the url of the document in the iframe, or null if it's a document of another origin.
 */
function getSameOriginUrl(iframe: HTMLIFrameElement): string | null {
	try {
		const { href } = iframe.contentWindow!.location;
		return new URL(href).origin === location.origin ? href : null;
	} catch {
		return null;
	}
}

/**
 * Whether the iframe has the stub document that the gateway serves for the pages of fragments, see web.ts.
 */
function hasLoadedStub(iframe: HTMLIFrameElement): boolean {
	return (
		iframe.contentDocument?.title === 'Web Fragments: reframed' ||
		// TODO: remove in version 0.9 or later (but before 1.0)
		iframe.contentDocument?.title === ''
	);
}

function requestedUrlWithoutHash(src: string): string {
	const url = new URL(src, location.href);
	url.hash = '';
	return url.href;
}

function createNotServedError(url: string, fragmentId: string): WebFragmentError {
	return new WebFragmentError(`Failed to load ${url}, because it is not served by fragment "${fragmentId}"`);
}
