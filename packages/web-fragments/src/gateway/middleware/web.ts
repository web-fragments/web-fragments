/**
 * The middleware provides support for Web request-response handling using fetch-like behavior, and for Node.js native http request and responses object, including using Connect framework, via the imported adaptor.
 */

import {
	FragmentGateway,
	FragmentMiddlewareOptions,
	FragmentConfig,
	FragmentGatewayConfig,
	isHttpOrigin,
	quote,
	redactCredentials,
} from '../fragment-gateway';
import { HTMLRewriter } from '@web-fragments/html-rewriter';
import { WF_DOCUMENT_STYLES, WF_HOST_STYLES } from '../default-styles';
import { FragmentRequestType, identifyRequestType, isServiceWorker } from '../request-type';
import { isBoundFragment } from '../../is-bound-fragment';
import { urlPatternLoader } from '../url-pattern';

// workerd re-encodes outgoing bodies to match their Content-Encoding header; Node.js sends the body as is.
// navigator.userAgent needs the global_navigator compat flag (default since 2022-03-21); without it
// the headers get dropped on workerd too, which only costs compression.
const runtimeReEncodesResponseBodies = () => globalThis.navigator?.userAgent === 'Cloudflare-Workers';

// Content codings that every fetch() implementation we support decodes transparently (undici in Node.js 20+,
// Deno, Bun). zstd is left out on purpose: undici only decodes it since v7 (Node.js 24), on Node.js 22 a zstd
// body comes back still encoded. workerd itself narrows outgoing requests to "br, gzip" in the same way.
const FETCH_DECODED_CODINGS = ['gzip', 'x-gzip', 'deflate', 'br'];

// Content codings the gateway decodes itself, mapped to their DecompressionStream format. Each has a signature, so
// an encoded body can be told apart from a decoded one that still carries the headers of the encoded payload. br has
// no signature, so fetchFragment() doesn't ask a fetcher for it when the gateway may have to rewrite the html.
const SELF_DECODED_CODINGS: Record<string, CompressionFormat> = { gzip: 'gzip', 'x-gzip': 'gzip', deflate: 'deflate' };

/** True for the request methods that carry no body. */
function isBodilessMethod(method: string): boolean {
	return method === 'GET' || method === 'HEAD';
}

/**
 * Request headers that let the app shell answer with less than its full html: a 304 Not Modified, or a 206 Partial
 * Content. The gateway can't pierce a fragment into either, so it drops them from the app shell request of a pierced
 * navigation. See https://github.com/web-fragments/web-fragments/issues/358
 */
const PARTIAL_OR_CONDITIONAL_REQUEST_HEADERS = ['if-none-match', 'if-modified-since', 'range', 'if-range'];

/**
 * Response headers that validate the app shell's html. They don't describe a page with a fragment pierced into it, so
 * a client that revalidates with them would keep a stale fragment. See https://github.com/web-fragments/web-fragments/issues/358
 */
const APP_SHELL_VALIDATOR_HEADERS = ['etag', 'last-modified'];

let warnedAboutAppShell304 = false;

const MAX_DUPLICATE_ERRORS = 100;

/**
 * Creates middleware for handling web-based fragment rendering, for runtimes with the fetch API, such as Cloudflare
 * Workers, Deno, Bun or a Service Worker.
 *
 * In a Service Worker, the middleware adapts to the browser: it sees requests before the browser adds the Fetch
 * Metadata headers, so it identifies them by `Request.destination`, and it fetches fragments as a browser does (as CORS
 * requests that follow redirects).
 *
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - A middleware function for processing web requests.
 */
export function getWebMiddleware(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions = {},
): (request: Request, next: (request?: Request) => Promise<Response>) => Promise<Response> {
	const inServiceWorker = isServiceWorker();
	const { additionalHeaders = {}, mode = 'development' }: FragmentMiddlewareOptions = options;

	/** The errors about duplicate elements logged so far. Requests control their paths, so there is a limit. */
	const loggedDuplicateErrors = new Set<string>();
	function logDuplicateError(message: string) {
		if (loggedDuplicateErrors.has(message) || loggedDuplicateErrors.size >= MAX_DUPLICATE_ERRORS) return;
		loggedDuplicateErrors.add(message);
		console.error(message);
	}

	urlPatternLoader.preload();

	return async (request: Request, next: (request?: Request) => Promise<Response>): Promise<Response> => {
		const { origin, pathname, search } = new URL(request.url);

		// A Service Worker also intercepts requests to other origins, such as a CDN or a fragment endpoint. Fragment
		// routes only apply to the app's own origin, so pass the others on untouched.
		if (inServiceWorker && origin !== (globalThis as { location?: { origin: string } }).location?.origin) {
			return next();
		}

		// On Node.js 22, wait for the URLPattern polyfill that route patterns are matched with.
		// If it isn't installed, this rejects, and the server or framework answers the request with an error.
		const urlPatternLoading = urlPatternLoader.load();
		if (urlPatternLoading) await urlPatternLoading;

		const requestFragmentId = request.headers.get('x-web-fragment-id') ?? undefined;
		const matchedFragment = gateway.matchRequestToFragment(`${pathname}${search}`, requestFragmentId);

		/**
		 * Handle app shell (legacy app) requests
		 * --------------------------------------
		 *
		 * If this request doesn't match any fragment routes, then send it to the legacy app by calling the next() middleware function.
		 */
		if (!matchedFragment) {
			// Fetch the app shell response from the origin and clone it so we can modify it
			const originalNextResponse = await next();
			if (isOpaqueResponse(originalNextResponse)) return originalNextResponse;
			const appShellResponse = new Response(originalNextResponse.body, originalNextResponse);
			appShellResponse.headers.append('x-web-fragment-id', '<app-shell>');
			return appShellResponse;
		}

		const requestType = identifyRequestType(request);

		/**
		 * Handle IFrame request from reframed
		 * ----------------------------
		 *
		 * If this request was initiated by an iframe (via reframed), return a stub document.
		 *
		 * Reframed has to set the iframe's `src` to the fragment URL to have its `document.location` reflect the correct value (and also avoid same-origin policy restrictions).
		 *
		 * However, we don't want the iframe's document to actually contain the fragment's content; we're only using it as an isolated execution context. Returning a stub document here is our workaround to that problem.
		 */
		if (requestType === 'iframe') {
			// The title below is used be reframed to detect gateway misconfiguration. See reframed.ts
			return new Response('<!doctype html><title>Web Fragments: reframed</title>', {
				// !!! Important: the header name must be Camel-Cased for overriding via the iframesHeaders to work !!!
				headers: {
					'Content-Type': 'text/html;charset=UTF-8',
					Vary: 'sec-fetch-dest',
					'X-Web-Fragment-Id': matchedFragment.fragmentId,
					// cache the response for 1 hour and then revalidate in the background just in case we need to make some changes to the served content in the future
					'Cache-Control': 'max-age=3600, public, stale-while-revalidate=31536000',
					...matchedFragment.iframeHeaders,
				},
			});
		}

		// Forward the request to the fragment endpoint
		const fragmentResponsePromise =
			// but only if we are about to pierce, or are proxying the request to the fragment endpoint
			matchedFragment.piercing || requestType !== 'navigation'
				? fetchFragment(request, requestType, matchedFragment, additionalHeaders, mode)
				: undefined; //Promise.reject('Unexpected fragment request');

		/**
		 * Handle SSR request from a hard navigation
		 * ----------------------------
		 *
		 * For hard navigations we need to combine the appShell response with fragment response.
		 */
		if (requestType === 'navigation') {
			// The fragment response isn't needed if the app shell fails or isn't pierced. Release it then, and don't let
			// a failed fragment fetch become an unhandled rejection, which can terminate the process.
			const discardFragmentResponse = () => {
				fragmentResponsePromise?.then(
					(response) => response.body?.cancel().catch(() => {}),
					() => {},
				);
			};

			// The gateway needs the app shell's full html to pierce the fragment into, so don't let the app shell answer a
			// conditional or range request of a pierced page with a 304 or a 206. A request with a body keeps its headers:
			// it never gets a 304, and its body can be read only once.
			const shellRequestHeadersToDrop =
				matchedFragment.piercing && isBodilessMethod(request.method)
					? PARTIAL_OR_CONDITIONAL_REQUEST_HEADERS.filter((name) => request.headers.has(name))
					: [];
			let appShellRequest: Request | undefined;
			if (shellRequestHeadersToDrop.length) {
				const headers = new Headers(request.headers);
				shellRequestHeadersToDrop.forEach((name) => headers.delete(name));
				appShellRequest = new Request(request, { headers });
			}

			// Fetch the app shell response from the origin and clone it so we can modify it
			let originalNextResponse: Response;
			try {
				originalNextResponse = await (appShellRequest ? next(appShellRequest) : next());
			} catch (error) {
				discardFragmentResponse();
				throw error;
			}
			if (isOpaqueResponse(originalNextResponse)) {
				discardFragmentResponse();
				return originalNextResponse;
			}
			const appShellResponse = new Response(originalNextResponse.body, originalNextResponse);

			const isHTMLResponse = appShellResponse.headers.get('content-type')?.startsWith('text/html');

			if (appShellResponse.status === 304 && appShellRequest && !warnedAboutAppShell304) {
				warnedAboutAppShell304 = true;
				console.warn(
					`Web Fragments: the app shell answered a conditional request for ${pathname}, where the gateway pierces the ` +
						`"${matchedFragment.fragmentId}" fragment, with a 304 Not Modified, so the client may keep showing a stale ` +
						'fragment. Make the next() function you pass to the gateway middleware send the request that the middleware ' +
						'passes to it, for example: middleware(request, (shellRequest = request) => fetch(shellRequest))',
				);
			}

			// If the app shell response is an error or not HTML or we are not piercing, pass it through to the client
			if (!appShellResponse.ok || !isHTMLResponse || !matchedFragment.piercing) {
				discardFragmentResponse();
				appShellResponse.headers.append('vary', 'sec-fetch-dest');
				appShellResponse.headers.append('x-web-fragment-id', '<app-shell>');
				return appShellResponse;
			}

			// Combine the html responses from the fragment and app shell
			let piercedFragmentHeaders: Headers;
			return fragmentResponsePromise!
				.then(function rejectErrorResponses(response: Response) {
					if (response.ok) return response;
					throw response;
				})
				.then(decodeFragmentHtmlToPierce)
				.catch(async function handleFetchErrorsAndDecode(error: Response | Error) {
					// an onEndpointFetchError response is built by the app, so it may be encoded too
					return decodeFragmentHtmlToPierce(await handleFetchErrors(error));
				})
				.then((piercedResponse) => {
					// the headers to forward come from the response that is pierced: the fragment's, or its onEndpointFetchError fallback
					piercedFragmentHeaders = piercedResponse.headers;
					return piercedResponse;
				})
				.then(stripDoctype)
				.then((response) => rewriteFragmentHtml(response, { fragmentId: matchedFragment.fragmentId, pierced: true }))
				.then((fragmentResponse) =>
					embedFragmentIntoShellApp({
						appShellResponse,
						fragmentResponse,
						fragmentConfig: matchedFragment,
						pathname,
						gateway: gateway,
					}),
				)
				.then((combinedResponse) => {
					// The app shell's validators describe the app shell alone, not the page with the fragment pierced into it.
					// A client that revalidated the page with them would get a 304 and keep a stale fragment.
					APP_SHELL_VALIDATOR_HEADERS.forEach((name) => combinedResponse.headers.delete(name));
					// Append Vary header to prevent BFCache issues
					combinedResponse.headers.append('vary', 'sec-fetch-dest');
					// Append X-Web-Fragment-Id for debugging purposes
					combinedResponse.headers.append('x-web-fragment-id', matchedFragment.fragmentId);
					forwardFragmentHeaders(piercedFragmentHeaders, combinedResponse.headers, matchedFragment);
					return combinedResponse;
				})
				.catch(renderErrorResponse);
		}

		const fragmentResponse = await fragmentResponsePromise!
			.then(function rejectSoftNavigationErrorResponses(response: Response) {
				// A soft navigation shows the same error html as a pierced page. Without an onEndpointFetchError, the fragment's own
				// error page says more than the default one. Assets and data requests always get the fragment's real response.
				if (requestType === 'soft-navigation' && matchedFragment.onEndpointFetchError && response.status >= 400)
					throw response;
				return response;
			})
			.catch((error) =>
				// There is no app shell to embed an error response into, so serve it even if onEndpointFetchError asked to override.
				handleFetchErrors(error).catch((response) => {
					if (response instanceof Response) return response;
					throw response;
				}),
			);
		if (isOpaqueResponse(fragmentResponse) || serviceWorkerRedirects.has(fragmentResponse)) return fragmentResponse;

		/**
		 * Handle SSR request from a soft navigation
		 * ----------------------------
		 *
		 * Pass through the fragment response with its <html>, <head> and <body> tags prefixed, and append the vary
		 * header to prevent BFCache issues.
		 */
		if (requestType === 'soft-navigation') {
			let softNavResponse = fragmentResponse;
			let rewriteHtml = true;

			if (
				!runtimeReEncodesResponseBodies() &&
				fragmentResponse.headers.get('content-type')?.toLowerCase().startsWith('text/html')
			) {
				// rewriteFragmentHtml() can't rewrite encoded bytes, and rewriting them would corrupt them. Html that the
				// gateway can't decode goes to the client untouched, so that the client can still decode it.
				const result = await decodeFragmentBody(fragmentResponse);
				if ('response' in result) {
					softNavResponse = result.response;
				} else {
					softNavResponse = result.undecoded;
					rewriteHtml = false;
				}
			}

			const fragmentSoftNavResponse = new Response(softNavResponse.body, softNavResponse);
			fragmentSoftNavResponse.headers.append('vary', 'sec-fetch-dest');
			// a data request for the same url has the same Sec-Fetch-Dest, but gets the fragment's response unchanged
			fragmentSoftNavResponse.headers.append('vary', 'x-fragment-mode');
			// the gateway picks one of several fragments that match the same url by this header
			fragmentSoftNavResponse.headers.append('vary', 'x-web-fragment-id');
			fragmentSoftNavResponse.headers.append('x-web-fragment-id', matchedFragment.fragmentId);
			if (matchedFragment.exportNamedIframes !== undefined) {
				// tells the browser the fragment's exportNamedIframes config, see FragmentConfig
				fragmentSoftNavResponse.headers.set(
					'x-web-fragment-export-named-iframes',
					String(matchedFragment.exportNamedIframes),
				);
			}

			return rewriteHtml
				? rewriteFragmentHtml(fragmentSoftNavResponse, { fragmentId: matchedFragment.fragmentId, pierced: false })
				: fragmentSoftNavResponse;
		}

		/**
		 * Handle Asset or Data request
		 * ----------------------------
		 *
		 * Simply pass through the fragment response. The body of a data request's response, such as JSON, a
		 * Server-Sent Events stream or html that the fragment fetches itself, isn't rewritten, whatever its type.
		 * See https://github.com/web-fragments/web-fragments/issues/405
		 */
		const fragmentAssetResponse = new Response(fragmentResponse.body, fragmentResponse);
		fragmentAssetResponse.headers.append('x-web-fragment-id', matchedFragment.fragmentId);
		if (requestType === 'data') {
			// Keep the browser from reusing a data response for a navigation or a soft navigation to the same url, or
			// for a request to the same url that names another fragment in its X-Web-Fragment-Id header.
			fragmentAssetResponse.headers.append('vary', 'sec-fetch-dest');
			fragmentAssetResponse.headers.append('vary', 'x-fragment-mode');
			fragmentAssetResponse.headers.append('vary', 'x-web-fragment-id');
		}

		if (
			mode === 'development' &&
			runtimeReEncodesResponseBodies() &&
			['gzip', 'br'].includes(fragmentAssetResponse.headers.get('content-encoding')!)
		) {
			// Miniflare only: elsewhere a still-encoded fetcher body must keep its Content-Encoding, and our
			// own fetch() responses already had the stale headers dropped (see dropStaleEncodingHeaders).
			// Due to a bug in miniflare which doesn't pass through compressed responses correctly,
			// we need to set the content-encoding to identity in development mode which somehow makes
			// miniflare pass this responses via chunked encoding which prevents the content-length from being
			// mismatched and the response being cut off abruptly.
			//  https://github.com/cloudflare/workers-sdk/issues/6577
			//  https://github.com/cloudflare/workers-sdk/issues/8004
			//  https://github.com/opennextjs/opennextjs-aws/pull/718/files#diff-1102925bd511dd8915dbfd18689c1a3351c17ceef436f0027a3caa0548edbc74R56-R61
			//  https://github.com/wakujs/waku/issues/1237
			fragmentAssetResponse.headers.set('Content-Encoding', 'identity');
		}

		return fragmentAssetResponse;

		/**
		 * Decodes a fragment response (or an onEndpointFetchError response) that is still encoded before piercing it.
		 * The html transforms rewrite text, so they would rewrite the compressed bytes and produce garbage.
		 * A response that can't be decoded throws, so that the fragment fetch error is served instead.
		 */
		async function decodeFragmentHtmlToPierce(response: Response): Promise<Response> {
			// on workerd a response body is always the decoded representation
			if (runtimeReEncodesResponseBodies()) return response;
			const result = await decodeFragmentBody(response);
			if ('response' in result) return result.response;
			throw new Error(`Can't pierce the fragment response: ${result.error}`);
		}

		async function handleFetchErrors(fragmentResponseOrError: Response | Error) {
			const { onEndpointFetchError = defaultOnEndpointFetchError } = matchedFragment!;

			let onEndpointFetchErrorResponse;
			try {
				onEndpointFetchErrorResponse = await onEndpointFetchError(request, fragmentResponseOrError);
			} catch (error) {
				console.error('onEndpointFetchError failed! Using defaultOnEndpointFetchError handler instead', {
					cause: error,
				});
				onEndpointFetchErrorResponse = await defaultOnEndpointFetchError(request, fragmentResponseOrError);
			}
			const { overrideResponse } = onEndpointFetchErrorResponse;
			// the app may have built this response from a fragment endpoint's response
			const response = dropReservedHeaders(onEndpointFetchErrorResponse.response);

			if (overrideResponse) throw response;
			return response;
		}

		async function defaultOnEndpointFetchError(fragmentRequest: Request, fragmentResponseOrError: Response | Error) {
			const { endpoint } = matchedFragment!;
			const fetchError = fragmentResponseOrError instanceof Response;
			// An onEndpointFetchError that threw may have read the body already. It can't be read twice. Production mode doesn't
			// show the body, so don't wait for it there.
			const body =
				mode === 'development' && fetchError && !fragmentResponseOrError.bodyUsed
					? await fragmentResponseOrError.text()
					: '';
			return {
				response: new Response(
					mode === 'development'
						? `<p>Failed to fetch fragment!<br>
										Endpoint: ${typeof endpoint === 'function' ? 'a fetch function' : endpoint}<br>
										Request: ${fragmentRequest.method} ${fragmentRequest.url}<br>
										${
											fetchError
												? `Response: HTTP ${fragmentResponseOrError.status} ${fragmentResponseOrError.statusText}${
														fragmentResponseOrError.status >= 300 &&
														fragmentResponseOrError.status < 400 &&
														fragmentResponseOrError.headers.has('location')
															? `<br> Location: ${fragmentResponseOrError.headers.get('location')}`
															: ''
													}<br>${body}`
												: `Internal exception: ${fragmentResponseOrError}<br>
										 		Stack: <br>${fragmentResponseOrError.stack}`
										}</p>`
						: '<p>There was a problem fulfilling your request.</p>',
					{ status: 500, headers: [['content-type', 'text/html']] },
				),
				overrideResponse: false,
			};
		}
	};

	/**
	 * Fetches a fragment from a specified endpoint.
	 *
	 * @param {Request} originalRequest - The original request object.
	 * @param {FragmentRequestType} requestType - The type of the original request.
	 * @param {FragmentConfig} fragmentConfig - Configuration containing the fragment endpoint.
	 * @param {Record<string, string>} additionalHeaders - Additional headers to include in the request.
	 * @param {string} mode - The environment mode (e.g., 'development').
	 * @returns {Promise<Response>} - The fetched fragment response.
	 */
	async function fetchFragment(
		originalRequest: Request,
		requestType: FragmentRequestType,
		fragmentConfig: FragmentConfig,
		additionalHeaders: HeadersInit = {},
		mode: string = 'development',
	): Promise<Response> {
		const { endpoint } = fragmentConfig;
		const requestUrl = new URL(originalRequest.url);

		// an endpoint function gets the request with the url that the client requested
		const fragmentReqUrl =
			typeof endpoint === 'function' ? requestUrl : new URL(`${requestUrl.pathname}${requestUrl.search}`, endpoint);

		const fetchingToPierce = requestType === 'navigation';

		/**
		 * A hard navigation with a request body, such as a form POST without JavaScript, belongs to the app shell,
		 * which owns the document. A body can be read only once, so the app shell gets the request with its body
		 * through next(), and the fragment to pierce renders the same URL with a GET, just like after a POST-redirect-GET.
		 * See https://github.com/web-fragments/web-fragments/issues/368
		 *
		 * In a Service Worker, this also leaves the body of event.request unread, so next() can still fetch it.
		 */
		const fragmentReq =
			fetchingToPierce && !isBodilessMethod(originalRequest.method)
				? new Request(fragmentReqUrl, {
						method: 'GET',
						headers: originalRequest.headers,
						signal: originalRequest.signal,
					})
				: new Request(
						fragmentReqUrl,
						inServiceWorker ? await serviceWorkerFragmentRequestInit(originalRequest) : originalRequest,
					);

		// if we are about to pierce a fragment, drop headers that apply only to the overall document request
		if (fetchingToPierce) {
			fragmentReq.headers.delete('if-none-match');
			fragmentReq.headers.delete('if-modified-since');
			// and those that describe a request body the fragment doesn't get
			for (const name of [...fragmentReq.headers.keys()]) {
				if (name.startsWith('content-')) fragmentReq.headers.delete(name);
			}
			fragmentReq.headers.delete('transfer-encoding');
		}

		// TODO: add timeout handling
		//const abortController = new AbortController();
		//const timeoutTimer = abortIfSlow && setTimeout(() => abortController.abort(), 1_500);

		// forward the original protocol and host info to the fragment endpoint
		fragmentReq.headers.set(
			'x-forwarded-proto',
			originalRequest.headers.get('x-forwarded-proto') || requestUrl.protocol.slice(0, -1),
		);
		fragmentReq.headers.set('x-forwarded-host', originalRequest.headers.get('x-forwarded-host') || requestUrl.host);

		// attach additionalHeaders to fragment request
		Object.entries(additionalHeaders).forEach(([name, value]) => {
			fragmentReq.headers.set(name, value);
		});

		// Note: we don't want to forward the sec-fetch-dest since we usually need
		//       custom logic so that we avoid returning full htmls if the header is
		//       not set to 'document'
		fragmentReq.headers.set('sec-fetch-dest', 'empty');

		// Add a header for signaling embedded mode
		fragmentReq.headers.set('x-fragment-mode', 'embedded');

		if (mode === 'development' && fragmentReq.headers.get('accept-encoding')?.includes('zstd')) {
			// zstd is not currently supported during local development (with miniflare)
			// https://github.com/cloudflare/workers-sdk/issues/9522
			// so we set the accept-encoding to gzip and brotli
			fragmentReq.headers.set('Accept-Encoding', 'gzip, br');
		}

		// the gateway rewrites the html of pierced fragments and of soft navigations
		const mayRewriteHtml = fetchingToPierce || requestType === 'soft-navigation';
		if (typeof endpoint === 'function' && mayRewriteHtml && !runtimeReEncodesResponseBodies()) {
			// A function may return a Response with a body that is still encoded, which the gateway must decode before
			// rewriting its html (see decodeFragmentBody). Only ask for codings that it can decode.
			fragmentReq.headers.set('Accept-Encoding', 'gzip, deflate');
		}

		// make the request and ensure we don't follow redirects
		// redirects should be sent all the way to the client, which can then decide to follow them or not
		// this ensures that window.location is updated in the reframed iframe if the fragment returns a redirect
		// A Service Worker can't pass a redirect on (fetch() turns it into an opaque response) unless it answers a
		// navigation, so there it handles redirects the way the original request asked for.
		const redirect = inServiceWorker ? originalRequest.redirect : 'manual';

		// an endpoint function either answers the request itself, or says which request the gateway should send
		const requestOrResponse =
			typeof endpoint === 'function'
				? await resolveEndpointResult(await endpoint(fragmentReq, { redirect }), fragmentReq, fragmentConfig.fragmentId)
				: fragmentReq;
		const requestToSend = requestOrResponse instanceof Request ? requestOrResponse : undefined;
		if (requestToSend && !runtimeReEncodesResponseBodies()) {
			// Only ask for codings that fetch() is known to decode, so that dropStaleEncodingHeaders() can rely on it.
			// The gateway sends the decoded body to the client, so the client's own Accept-Encoding doesn't apply here.
			requestToSend.headers.set('Accept-Encoding', 'gzip, deflate, br');
		}

		const fetchedResponse =
			requestOrResponse instanceof Request
				? await globalThis.fetch(requestOrResponse, { redirect })
				: requestOrResponse;

		if (inServiceWorker && fetchedResponse.redirected) {
			const sentUrl = requestToSend ? new URL(requestToSend.url) : requestUrl;
			return redirectThroughServiceWorker(fetchedResponse, sentUrl, requestUrl);
		}

		const fragmentResponse = dropReservedHeaders(fetchedResponse);
		if (runtimeReEncodesResponseBodies()) return fragmentResponse;

		// Only our own fetch() is known to decode the body. A function may return a Response with a body that is
		// still encoded (e.g. an app with compression middleware), so its headers stay unless the body is decoded.
		return requestToSend
			? await dropStaleEncodingHeaders(fragmentResponse)
			: await dropStaleFetcherEncodingHeaders(fragmentResponse);

		// TODO: add timeout handling
		// return fetch(fragmentReq, { signal: abortController.signal }).finally(
		// 	() => timeoutTimer && clearTimeout(timeoutTimer),
		// );
	}

	/**
	 * Turns what an endpoint function returned into the request that the gateway should send, or the function's response.
	 *
	 * @param result what the function returned, which may be anything if the app isn't type-checked
	 * @param receivedReq the request that the function was called with
	 * @returns a new Request with mutable headers, or the Response as it is
	 */
	async function resolveEndpointResult(
		result: unknown,
		receivedReq: Request,
		fragmentId: string,
	): Promise<Request | Response> {
		if (typeof result === 'string') {
			if (!isHttpOrigin(result)) {
				// The value may come from the request, and the error is shown as html in development, so escape `<`
				const actual = quote(redactCredentials(result)).replaceAll('<', '\\u003c');
				throw new Error(
					`Web Fragments: the endpoint function of fragment "${fragmentId}" returned the string ${actual}, but a string ` +
						'must be an http: or https: origin, such as "https://shop.example.com". The gateway adds the path and query ' +
						'of the request itself. To change the path, return a Request.',
				);
			}
			const { pathname, search } = new URL(receivedReq.url);
			const url = new URL(result);
			url.pathname = pathname;
			url.search = search;
			return new Request(url, inServiceWorker ? await serviceWorkerFragmentRequestInit(receivedReq) : receivedReq);
		}

		if (result instanceof Request) {
			// Unlike 'follow', which is the default, 'error' is always a choice, so don't ignore it silently.
			if (result.redirect === 'error' && !inServiceWorker) {
				throw new Error(
					`Web Fragments: the endpoint function of fragment "${fragmentId}" returned a Request with redirect: 'error', ` +
						'but the gateway always passes redirects on to the browser. Remove the redirect option.',
				);
			}
			// copy it, because its headers may be immutable
			const request = new Request(result);
			// Add the gateway's own headers that it doesn't have, for example because the function built it from scratch.
			// Never add the visitor's, such as cookies: the function may have left them out on purpose.
			const gatewayHeaderNames = ['x-forwarded-proto', 'x-forwarded-host', 'sec-fetch-dest', 'x-fragment-mode'];
			for (const name of [...gatewayHeaderNames, ...Object.keys(additionalHeaders)]) {
				const value = receivedReq.headers.get(name);
				if (value !== null && !request.headers.has(name)) request.headers.set(name, value);
			}
			return request;
		}

		// not instanceof, because the Response may come from another implementation, such as the undici package
		if (typeof result === 'object' && result !== null && 'status' in result && 'headers' in result) {
			return result as Response;
		}

		const actual =
			result === null ? 'null' : typeof result === 'object' ? (result.constructor?.name ?? 'an object') : typeof result;
		throw new Error(
			`Web Fragments: the endpoint function of fragment "${fragmentId}" must return a string (the origin to send the ` +
				'request to), a Request (an instance of the global Request class) or a Response, or a promise of one of them, ' +
				`but it returned ${actual}.`,
		);
	}

	/**
	 * Embeds a fetched fragment into the host HTML document.
	 * @param {Response} hostResponse - The response object of the host HTML.
	 * @param {FragmentConfig} fragmentConfig - Configuration object for the fragment.
	 * @returns {Function} - A function that processes and integrates the fragment response.
	 */
	async function embedFragmentIntoShellApp({
		appShellResponse,
		fragmentResponse,
		fragmentConfig,
		gateway,
		pathname,
	}: {
		appShellResponse: Response;
		fragmentResponse: Response;
		fragmentConfig: FragmentConfig;
		gateway: FragmentGatewayConfig;
		pathname: string;
	}) {
		const { fragmentId, piercingClassNames = [], exportNamedIframes } = fragmentConfig;
		// tells <web-fragment-host> the fragment's exportNamedIframes config, see FragmentConfig
		const exportNamedIframesAttr =
			exportNamedIframes === undefined ? '' : ` export-named-iframes="${exportNamedIframes}"`;

		// HTMLRewriter takes the fragment's body as a stream, and writes it into the app shell as it arrives. The page
		// starts with the app shell's first bytes, and the gateway never holds a whole response in memory.
		// See https://github.com/web-fragments/web-fragments/pull/104 and https://github.com/web-fragments/web-fragments/issues/373
		// A fragment that fails after its headers arrived aborts the page. Nothing else would say why: log it.
		const logFragmentError = (error: unknown) => {
			console.error(`WF Gateway: the response of fragment "${fragmentId}" failed, aborted the page`, error);
			markAsLogged(error);
		};
		const fragmentHost = streamOf.bind(
			null,
			logFragmentError,
		)`<web-fragment-host class="${piercingClassNames.join(' ')}" fragment-id="${fragmentId}"${exportNamedIframesAttr} data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${fragmentResponse.body ?? ''}</wf-document></template></web-fragment-host>`;
		let fragmentPierced = false;

		/**
		 * A bound fragment can be on a page only once: its response can be read only once, and it shares the page's
		 * location. An app shell with a second bound <web-fragment> for the fragment is a mistake in the app, so say so.
		 * The page has already started, so it can't fail anymore: only the first element is pierced.
		 */
		const reportDuplicate = (element: { append(content: string, options: { html: boolean }): unknown }) => {
			const message = duplicateFragmentMessage(fragmentId, pathname);
			logDuplicateError(message);
			if (mode === 'development') {
				// <web-fragment> looks for data-wf-duplicate, and removes the error if it gets to show the fragment after all
				element.append(
					`<template shadowrootmode="open"><p data-wf-duplicate style="color: #b00020; font: 14px/1.4 sans-serif;">${escapeHtml(message)}</p></template>`,
					{ html: true },
				);
			}
		};

		// Elements in a <template> aren't part of the page: the app may clone them later, once or many times, or never.
		// The exception is declarative shadow DOM, which the browser attaches while it parses the page.
		let inertTemplateDepth = 0;

		// The fragment's response is of no use once the app shell fails, or the client goes away. Both reach the app
		// shell's body: a failure comes out of it, and the rewriter cancels it when its own output is cancelled.
		const appShellBody = appShellResponse.body && onSettled(appShellResponse.body, () => fragmentHost.discard());

		// an app shell without a body has no place for the fragment either, and nothing for the rewriter to go through
		if (!appShellBody) fragmentHost.discard();

		return new HTMLRewriter()
			.on('head', {
				element(element) {
					element.prepend(
						// Inject WF stylesheet
						// Since fragments will most likely contain other block elements, WF related elements should be blocks themselves by default
						// prettier-ignore
						`<style>${WF_HOST_STYLES}</style>`,
						{ html: true },
					);
					element.append(gateway.piercingStyles ?? '', { html: true });
				},
			})
			.on('template', {
				element(element) {
					if (/^(open|closed)$/i.test(element.getAttribute('shadowrootmode') ?? '')) return;
					inertTemplateDepth++;
					element.onEndTag(() => {
						inertTemplateDepth--;
					});
				},
			})
			.on('web-fragment', {
				element(element) {
					if (element.getAttribute('fragment-id') !== fragmentId) return;
					if (inertTemplateDepth > 0 || !isBoundFragment(element)) return;
					if (fragmentPierced) return reportDuplicate(element);
					element.append('<template shadowrootmode="open">', { html: true });
					element.append(fragmentHost.stream, { html: true });
					element.append('</template>', { html: true });
					fragmentPierced = true;
				},
			})
			.on('body', {
				element(element) {
					element.onEndTag((endTag) => {
						if (fragmentPierced) return;
						endTag.before(fragmentHost.stream, { html: true });
						fragmentPierced = true;
					});
				},
			})
			.onDocument({
				end() {
					// the app shell has no place for the fragment
					if (!fragmentPierced) fragmentHost.discard();
				},
			})
			.transform(new Response(appShellBody, appShellResponse));
	}
}

/**
 * The error for an app shell that contains more than one bound <web-fragment> element for a fragment.
 */
function duplicateFragmentMessage(fragmentId: string, pathname: string): string {
	return (
		`Web Fragments: the app shell for ${pathname} contains more than one bound <web-fragment fragment-id="${fragmentId}">. ` +
		"A bound fragment shares the page's location, so only the first element shows it. " +
		'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
		'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once'
	);
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * Only a Service Worker gets opaque responses (status 0), e.g. for a redirected navigation or a no-cors request.
 * They can't be read or copied into a new Response, so the gateway passes them on as they are.
 */
function isOpaqueResponse(response: Response): boolean {
	return response.type === 'opaque' || response.type === 'opaqueredirect';
}

// Redirects from redirectThroughServiceWorker(), recognized by identity: nothing between it and the check in the
// middleware may clone or rewrap the Response, or the redirect is handled as a fragment response.
const serviceWorkerRedirects = new WeakSet<Response>();

/**
 * Turns a fragment response that a Service Worker got by following redirects back into a redirect.
 *
 * A Service Worker follows a fragment endpoint's redirects itself, since it can only pass an opaque redirect on to a
 * navigation. Passing the final response on as is would hide the redirect from the client (reframed relies on
 * `response.redirected` and `response.url`), and would serve the target from the fragment endpoint even when the app
 * shell or another fragment owns it. Instead, the client gets a redirect to the target on the app's origin, which
 * the browser follows through the Service Worker, so that the gateway routes it like any other request.
 *
 * The redirect is a 302, since the original status isn't known after following it: a POST that was redirected with
 * a 307 or 308 is retried as a GET.
 */
function redirectThroughServiceWorker(response: Response, fragmentReqUrl: URL, requestUrl: URL): Response {
	response.body?.cancel().catch(() => {});
	const target = new URL(response.url);
	const appTarget =
		target.origin === fragmentReqUrl.origin ? new URL(`${target.pathname}${target.search}`, requestUrl.origin) : target;
	const redirect = Response.redirect(appTarget.href, 302);
	serviceWorkerRedirects.add(redirect);
	return redirect;
}

/**
 * Builds the init for a fragment request made from a Service Worker.
 *
 * The browser doesn't let a Service Worker copy every property of the request it intercepted: a navigation's mode
 * can't be set by script, and a no-cors request would drop the headers that the gateway adds. The fragment request
 * is a CORS request, which sends cookies only to a same-origin fragment endpoint.
 */
async function serviceWorkerFragmentRequestInit(request: Request): Promise<RequestInit> {
	return {
		method: request.method,
		headers: request.headers,
		// browsers stream a request body only with duplex: 'half' over HTTP/2, so buffer it instead
		body: isBodilessMethod(request.method) ? null : await request.blob(),
		mode: 'cors',
		credentials: 'same-origin',
		signal: request.signal,
	};
}

/**
 * The `x-web-fragment` and `x-web-fragment-*` response headers are reserved for the gateway, which uses them to tell the
 * browser about a fragment. Drops the ones that a fragment endpoint sent, so that only the gateway can set them.
 */
function dropReservedHeaders(response: Response): Response {
	// Headers iterates over lowercase names
	const reserved = [...response.headers.keys()].filter(
		(name) => name === 'x-web-fragment' || name.startsWith('x-web-fragment-'),
	);
	// opaque responses (see isOpaqueResponse) have no readable headers, so they are passed on as they are
	if (!reserved.length) return response;

	// the headers of a fetch() response are immutable, so copy the response
	const copy = new Response(response.body, response);
	for (const name of reserved) copy.headers.delete(name);
	return copy;
}

/**
 * fetch() always hands back a decoded body, but keeps the Content-Encoding and Content-Length
 * headers of the encoded payload. Forwarding those headers as is makes clients truncate the
 * body or try to decode it a second time, so drop them. A strong ETag described the encoded
 * bytes, so weaken it, as proxies do when they decode a response.
 *
 * A zstd body is the exception: fetch() decodes it on Node.js 24 but not on Node.js 22, so the headers are only
 * dropped when the body doesn't start with a zstd frame.
 *
 * @see https://github.com/web-fragments/web-fragments/issues/293
 * @see https://github.com/web-fragments/web-fragments/issues/320
 */
async function dropStaleEncodingHeaders(response: Response): Promise<Response> {
	const codings = getContentCodings(response);
	if (!codings.length) return response;

	if (codings.every((coding) => FETCH_DECODED_CODINGS.includes(coding))) {
		return withDecodedBody(response, response.body);
	}

	// The gateway never asks for zstd, but an endpoint may send it anyway, and undici decodes it from v7 (Node.js 24)
	// on. Tell the two cases apart by the zstd frame signature, which decoded text never starts with.
	if (codings.length === 1 && codings[0] === 'zstd' && response.body) {
		const peeked = await peekSignature(response.body, 4);
		return isZstdFrame(peeked.signature) ? new Response(peeked.body, response) : withDecodedBody(response, peeked.body);
	}

	// fetch() passes a body with a coding it doesn't know through still encoded, and then the headers are right
	return response;
}

/**
 * A fetcher that wraps `fetch()` returns a body that fetch() already decoded, but with the Content-Encoding and
 * Content-Length headers of the encoded payload, while a fetcher like an app with compression middleware returns a
 * body that is still encoded. The headers alone can't tell the two apart, so drop them only when the body doesn't
 * start with the signature of its outermost coding (see hasSignature()); text never starts with those bytes.
 * br has no signature, so a br response keeps its headers.
 *
 * @see https://github.com/web-fragments/web-fragments/issues/321
 */
async function dropStaleFetcherEncodingHeaders(response: Response): Promise<Response> {
	// A response without a body (HEAD, 304) has no signature to check. A range from the middle of an encoded body
	// (206) doesn't start with the signature either, but is still encoded.
	if (!response.body || response.status === 206) return response;
	const formats = getContentCodings(response).map((coding) => SELF_DECODED_CODINGS[coding]);
	// br has no signature, and an unknown coding may be still encoded or not, so their headers stay
	if (!formats.length || !formats.every(Boolean)) return response;

	const peeked = await peekSignature(response.body);
	return hasSignature(formats.at(-1)!, peeked.signature)
		? new Response(peeked.body, response)
		: withDecodedBody(response, peeked.body);
}

/**
 * Builds a response for a decoded body: drops the headers that described the encoded payload, and weakens a
 * strong ETag, as proxies do when they decode a response.
 */
function withDecodedBody(response: Response, body: BodyInit | null): Response {
	const decodedResponse = new Response(body, response);
	decodedResponse.headers.delete('content-encoding');
	decodedResponse.headers.delete('content-length');
	const etag = decodedResponse.headers.get('etag');
	if (etag && !etag.startsWith('W/')) {
		decodedResponse.headers.set('etag', `W/${etag}`);
	}
	return decodedResponse;
}

/** The content codings of a response, in the order they were applied. */
function getContentCodings(response: Response): string[] {
	return (response.headers.get('content-encoding') ?? '')
		.toLowerCase()
		.split(',')
		.map((coding) => coding.trim())
		.filter((coding) => coding && coding !== 'identity');
}

/** True if the body starts with the signature of the format: the gzip magic number, or a zlib header. */
function hasSignature(format: CompressionFormat, [first = 0, second = 0]: Uint8Array): boolean {
	return format === 'gzip' ? first === 0x1f && second === 0x8b : first === 0x78 && ((first << 8) | second) % 31 === 0;
}

/**
 * True if the body starts with a zstd frame: the zstd magic number, or the magic number of a skippable frame
 * (0x184D2A50 to 0x184D2A5F), both little-endian.
 */
function isZstdFrame([first = 0, second = 0, third = 0, fourth = 0]: Uint8Array): boolean {
	const isFrame = first === 0x28 && second === 0xb5 && third === 0x2f && fourth === 0xfd;
	const isSkippableFrame = (first & 0xf0) === 0x50 && second === 0x2a && third === 0x4d && fourth === 0x18;
	return isFrame || isSkippableFrame;
}

/**
 * Reads the first `length` bytes of a stream, and returns them together with a stream of all of its bytes.
 */
async function peekSignature(stream: ReadableStream<Uint8Array<ArrayBuffer>>, length = 2) {
	const reader = stream.getReader();
	const head: Uint8Array<ArrayBuffer>[] = [];
	let headLength = 0;
	let done = false;
	while (headLength < length && !done) {
		const chunk = await reader.read();
		done = chunk.done;
		if (chunk.value) {
			head.push(chunk.value);
			headLength += chunk.value.length;
		}
	}

	const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(controller) {
			head.forEach((chunk) => controller.enqueue(chunk));
			if (done) controller.close();
		},
		async pull(controller) {
			const chunk = await reader.read();
			if (chunk.done) controller.close();
			else controller.enqueue(chunk.value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});

	return { signature: new Uint8Array(await new Blob(head).arrayBuffer()), body };
}

// Node.js reports zlib failures as a TypeError with an empty message and the reason in `cause`
const describeError = (error: unknown): string => {
	const { message, cause } = (error ?? {}) as { message?: string; cause?: { message?: string } };
	return message || cause?.message || String(error);
};

type DecodeResult = { response: Response } | { error: string; undecoded: Response };

/**
 * A fetcher endpoint may return a body that is still encoded (e.g. an app with compression middleware), and an
 * onEndpointFetchError response, which the app builds, may be encoded too. The gateway's html transforms rewrite text,
 * so the gateway decodes such a body first and drops the headers that described the encoded payload.
 *
 * A fetcher that wraps `fetch()` returns a decoded body that still carries the encoded payload's headers, and the
 * headers alone can't tell the two apart. So the body is only decoded when it starts with the signature of its
 * outermost coding (see hasSignature()); text never starts with those bytes. Otherwise the body is already decoded,
 * and only the stale headers are dropped. Stacked codings (e.g. `gzip, deflate`) are undone in reverse order.
 *
 * An encoded body is decoded completely before this returns, so that a malformed body is a reason the caller can
 * handle (the fragment fetch error when piercing), rather than a stream error halfway through a response that is
 * already being sent. This buffers the html, which only affects encoded responses.
 *
 * Not called on workerd, where a response body is always the decoded representation.
 *
 * @returns the decoded response, or the reason it couldn't be decoded together with an untouched copy of the
 * response (its body still encoded) that can be passed on instead
 * @see https://github.com/web-fragments/web-fragments/issues/322
 */
async function decodeFragmentBody(response: Response): Promise<DecodeResult> {
	const codings = getContentCodings(response);
	if (!codings.length || !response.body) return { response };

	const formats = codings.map((coding) => SELF_DECODED_CODINGS[coding]);
	if (!formats.every(Boolean)) {
		return { error: `the gateway can't decode content-encoding "${codings.join(', ')}"`, undecoded: response };
	}

	let peeked;
	try {
		peeked = await peekSignature(response.body);
	} catch (error) {
		const failedBody = new ReadableStream({ start: (controller) => controller.error(error) });
		return {
			error: `couldn't read the response body: ${describeError(error)}`,
			undecoded: new Response(failedBody, response),
		};
	}

	if (!hasSignature(formats.at(-1)!, peeked.signature)) return { response: withDecodedBody(response, peeked.body) };

	// keep an untouched copy of the encoded body to pass on if decoding fails
	const [encodedBody, untouchedBody] = peeked.body.tee();
	try {
		const decodedBody = formats
			.reverse()
			.reduce<ReadableStream<Uint8Array<ArrayBuffer>>>(
				(stream, format) => stream.pipeThrough(new DecompressionStream(format)),
				encodedBody,
			);
		const decodedBytes = await new Response(decodedBody).arrayBuffer();
		await untouchedBody.cancel();
		return { response: withDecodedBody(response, decodedBytes) };
	} catch (error) {
		return {
			error: `couldn't decode content-encoding "${codings.join(', ')}": ${describeError(error)}`,
			undecoded: new Response(untouchedBody, response),
		};
	}
}

/**
 * Strips <!doctype> from the response body.
 *
 * Nested doctype tags might cause some browsers to complain or choke (e.g. Firefox in some cases).
 *
 * Browsers don't materialize this tag in the DOM anyway so it should be ok to strip them (if it's nested within other elements).
 *
 * HTMLRewriter doesn't support modifying the doctype tag, so we strip it manually here.
 *
 * @param fragmentResponse
 * @returns
 */
export function stripDoctype(fragmentResponse: Response): Response {
	let firstChunk = true;

	const rewrittenBody = fragmentResponse.body
		?.pipeThrough(new TextDecoderStream())
		.pipeThrough(
			new TransformStream({
				transform(chunk, controller) {
					// it's highly unlikely that the first chunk won't contain the full doctype
					// so we don't need to bother buffering the chunks and instead can just check the first one
					if (firstChunk) {
						firstChunk = false;
						chunk = chunk.replace(/<!doctype[^>]*>/i, '');
					}

					controller.enqueue(chunk);
				},
			}),
		)
		.pipeThrough(new TextEncoderStream());
	return new Response(rewrittenBody, fragmentResponse);
}

/**
 * Rewrites the html of a fragment, so that it can be added to the main document:
 *
 * - <html>, <head>, and <body> tags are replaced with <wf-html>, <wf-head>, and <wf-body> tags. The main document already
 *   contains these three elements, and the DOM silently drops duplicates.
 * - In a pierced fragment, script tags and script preload/prefetch links become inert and don't execute.
 *
 * HTMLRewriter refuses html such as `<select><title>`, because it can't tell how a browser reads what follows. The page
 * has already started by then, so the fragment ends there, and the rest of the page is sent as usual.
 *
 * @param fragmentResponse response to rewrite
 * @param options.fragmentId the fragment to name in errors
 * @param options.pierced whether the html is pierced into the app shell
 * @returns rewritten response
 */
function rewriteFragmentHtml(
	fragmentResponse: Response,
	{ fragmentId, pierced }: { fragmentId: string; pierced: boolean },
): Response {
	let openSelects = 0;
	let openTemplates = 0;

	const rewriter = new HTMLRewriter()
		.on('html', {
			element(element: any) {
				element.tagName = 'wf-html';
			},
		})
		.on('head', {
			element(element: any) {
				element.tagName = 'wf-head';
			},
		})
		.on('body', {
			element(element: any) {
				element.tagName = 'wf-body';
			},
		})
		.on('template', {
			element(element: any) {
				openTemplates++;
				element.onEndTag(() => {
					openTemplates--;
				});
			},
		})
		// HTMLRewriter passes on content that no handler matches as it arrives, even half a tag. In a <select>, these
		// handlers match everything, so the html that was passed on never ends inside of a tag or a comment.
		.on('select', {
			element(element: any) {
				openSelects++;
				element.onEndTag(() => {
					openSelects--;
				});
			},
			comments() {},
			text() {},
		})
		.on('select *', { element() {} });

	if (pierced) {
		rewriter
			.on('link', {
				element(element: any) {
					const linkType = element.getAttribute('rel');
					if (linkType && (linkType === 'preload' || linkType === 'prefetch' || linkType === 'modulepreload')) {
						element.setAttribute('rel', 'inert-' + linkType);
					}
				},
			})
			.on('script', {
				element(element: any) {
					const scriptType = element.getAttribute('type');
					if (scriptType) {
						element.setAttribute('data-script-type', scriptType);
					}
					element.setAttribute('type', 'inert');
				},
			});
	}

	const rewritten = rewriter.transform(new Response(fragmentResponse.body, fragmentResponse));
	if (!rewritten.body) return rewritten;

	return new Response(
		endOnError(rewritten.body, (error) => {
			// other failures, such as a lost connection, still fail the response
			if (!openSelects || !/text content tag/.test(String(error))) return;
			console.error(`WF Gateway: the html of fragment "${fragmentId}" is cut off at a tag in a <select>`, error);
			// Whatever comes next closes the other open elements, but can't get out of a <template>
			return '</template>'.repeat(openTemplates);
		}),
		rewritten,
	);
}

/**
 * Returns a stream with the content of the given one. If that fails, and the callback returns a string for the error, the
 * stream ends with that string instead of failing.
 */
function endOnError(
	source: ReadableStream<Uint8Array>,
	getEnd: (error: unknown) => string | undefined,
): ReadableStream<Uint8Array> {
	const reader = source.getReader();
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				const { done, value } = await reader.read().catch((error) => {
					const end = getEnd(error);
					if (end === undefined) throw error;
					if (end) controller.enqueue(new TextEncoder().encode(end));
					return { done: true, value: undefined };
				});
				if (value) controller.enqueue(value);
				if (done) controller.close();
			},
			cancel: (reason) => reader.cancel(reason),
		},
		{ highWaterMark: 0 },
	);
}

/**
 * Appends the headers listed in the fragment's `forwardFragmentHeaders` from the pierced fragment response to the
 * combined response. A header the fragment response doesn't have isn't added.
 * @param {Headers} fragmentHeaders - The headers of the fragment response pierced into the app shell.
 * @param {Headers} combinedHeaders - The headers of the combined response.
 * @param {FragmentConfig} fragmentConfig - Configuration object for the fragment.
 */
function forwardFragmentHeaders(fragmentHeaders: Headers, combinedHeaders: Headers, fragmentConfig: FragmentConfig) {
	for (const header of fragmentConfig.forwardFragmentHeaders ?? []) {
		// Set-Cookie can't be combined into one value, so forward each cookie separately
		const values =
			header.toLowerCase() === 'set-cookie' ? fragmentHeaders.getSetCookie() : [fragmentHeaders.get(header)];
		for (const value of values) {
			if (value !== null) combinedHeaders.append(header, value);
		}
	}
}

/**
 * Renders an error response with a status of 500.
 *
 * @param {Response | Error} err - The error to handle.
 * @returns {Response} - The error response.
 */
function renderErrorResponse(err: Response | Error): Response {
	if (err instanceof Response) return err;
	console.error('WF Gateway Internal Server Error\n', err);
	return new Response('WF Gateway Internal Server Error', {
		status: 500,
		headers: { 'Content-Type': 'text/html' },
	});
}

/**
 * A tagged template that produces a ReadableStream of its content.
 * It supports interpolating other ReadableStreams, which allows you
 * to easily wrap streams with text or combine multiple streams, etc.
 *
 * An interpolated stream is read only as fast as the result is, and is cancelled when the result is.
 *
 * Also returns a function that discards the content: it cancels the interpolated streams, and ends the result, even
 * while the result is being read by someone else.
 *
 * @example
 * const wrappedBody = streamOf.bind(null, onError)`<template>${response.body}</template>`.stream;
 *
 * @param onStreamError called when an interpolated stream fails, right before the result fails with the same error
 */
function streamOf(
	onStreamError: (error: unknown) => void,
	strings: TemplateStringsArray,
	...values: Array<string | number | ReadableStream>
) {
	const encoder = new TextEncoder();
	// the parts that are left, in order: the strings and the values interleaved
	const parts: Array<string | ReadableStream> = [];
	strings.forEach((string, i) => {
		if (string) parts.push(string);
		if (i < values.length) {
			const value = values[i];
			if (value instanceof ReadableStream) parts.push(value);
			else if (String(value)) parts.push(String(value));
		}
	});

	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	let done = false;

	const cancelParts = () => {
		done = true;
		reader?.cancel().catch(() => {});
		for (const part of parts) if (part instanceof ReadableStream) part.cancel().catch(() => {});
		parts.length = 0;
	};

	const stream = new ReadableStream<Uint8Array>({
		start(streamController) {
			controller = streamController;
		},
		async pull() {
			while (!done) {
				if (reader) {
					const result = await reader.read().catch((error) => {
						if (!done) onStreamError(error);
						throw error;
					});
					if (done) return;
					if (!result.done) return controller.enqueue(result.value);
					reader = undefined;
					continue;
				}
				const part = parts.shift();
				if (part === undefined) {
					done = true;
					return controller.close();
				}
				if (typeof part === 'string') return controller.enqueue(encoder.encode(part));
				reader = part.getReader();
			}
		},
		cancel: cancelParts,
	});

	return {
		stream,
		discard() {
			if (done) return;
			cancelParts();
			try {
				controller.close();
			} catch {
				// the stream was cancelled or has failed already
			}
		},
	};
}

const LOGGED = Symbol.for('web-fragments:logged-error');

/** Marks an error as logged by the gateway, so that the Node.js adapter doesn't log it a second time. */
function markAsLogged(error: unknown) {
	if (typeof error !== 'object' || error === null) return;
	try {
		Object.defineProperty(error, LOGGED, { value: true });
	} catch {
		// a frozen error: it is logged twice on Node.js, which is harmless
	}
}

/**
 * Returns a stream with the content of the given one, which calls the callback once it fails or is cancelled.
 */
function onSettled(source: ReadableStream<Uint8Array>, callback: () => void): ReadableStream<Uint8Array> {
	const reader = source.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) controller.close();
				else controller.enqueue(value);
			} catch (error) {
				callback();
				controller.error(error);
			}
		},
		cancel(reason) {
			callback();
			return reader.cancel(reason);
		},
	});
}
