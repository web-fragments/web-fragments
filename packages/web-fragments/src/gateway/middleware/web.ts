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
import {
	FragmentRequestType,
	identifyRequestType,
	isReframedIframeRequest,
	isServiceWorker,
	removeReframedIframeMarker,
} from '../request-type';
import { isBoundFragment } from '../../is-bound-fragment';
import { fragmentIdOfDirectory, isInFragmentDirectory } from '../../fragment-directory';
import { urlPatternLoader } from '../url-pattern';
import { SIGNATURES, keepBodyReadable, peek } from './body-encoding';

/**
 * What the gateway needs from whoever fetches a response for it. Internal, not public API.
 */
export interface DecompressIntent {
	/**
	 * `true`: the gateway will rewrite the response, so its body has to arrive decoded (pierced and soft navigations).
	 * Left out: the gateway passes the response through (assets, data requests, an app shell that isn't pierced).
	 */
	wfDecompress?: boolean;
}

/**
 * What a runtime's middleware supplies to the gateway. The gateway itself has no compression code. It follows one
 * rule: a body it asked to rewrite (`wfDecompress: true`) arrives decoded. On workerd and in a service worker the runtime
 * sees to that, so the defaults here ignore the intent. On Node.js, `getNodeMiddleware()` supplies functions that act
 * on it. Internal, not public API.
 */
export interface GatewayRuntime {
	/** Changes the headers of a request for a fragment to ask only for responses that this runtime can receive. */
	prepareRequest(request: Request, intent: DecompressIntent): void;
	/**
	 * Sends a request to a fragment's server.
	 *
	 * @param init.clientSignal aborted once the client leaves. The request's own signal follows it only if the request was
	 *   made from the client's, and on Node.js only until one of the requests in between is garbage collected.
	 */
	sendRequest(
		request: Request,
		init: DecompressIntent & { redirect: RequestRedirect; clientSignal: AbortSignal },
	): Promise<Response>;
	/**
	 * Receives a response that the app built, in an endpoint function or in a fragment's `onEndpointFetchError`. It can be
	 * encoded too, or come from `fetch()` and still have the headers of the encoded payload.
	 *
	 * @param init.clientSignal aborted once the client leaves. A runtime that waits for the body to start has to stop then,
	 *   and cancel the body: the gateway can't, until it has the response.
	 */
	receiveAppResponse(
		response: Response,
		init: DecompressIntent & { clientSignal: AbortSignal },
	): Response | Promise<Response>;
}

/** The middleware that `createGatewayMiddleware()` returns: its `next()` takes the gateway's intent as well. */
export type GatewayMiddleware = (
	request: Request,
	next: (request?: Request, intent?: DecompressIntent) => Promise<Response>,
) => Promise<Response>;

const webRuntime: GatewayRuntime = {
	prepareRequest: () => {},
	sendRequest: (request, { redirect }) => globalThis.fetch(request, { redirect }),
	receiveAppResponse: (response) => response,
};

/**
 * The encodings whose headers `fetch()` keeps although it has decoded the body. On Deno (Netlify Edge Functions) and on
 * Node.js (Vercel Routing Middleware, for example) it does that, and the decoded body would then be sent with these
 * headers. Elsewhere there are none: workerd keeps the encoded bytes, and a browser hides what it decoded.
 */
function getStaleEncodings(): string[] {
	if ('Deno' in globalThis) return ['gzip', 'br'];

	if (!globalThis.navigator?.userAgent?.startsWith('Node.js/')) return [];

	// fetch() on Node.js comes from undici, which decodes zstd since 7.11. Early versions of Node.js 24 have an older one.
	const { versions } = (globalThis as { process?: { versions?: { undici?: string } } }).process ?? {};
	const [major, minor] = (versions?.undici ?? '0.0').split('.').map(Number);
	const decodesZstd = major > 7 || (major === 7 && minor >= 11);
	return ['gzip', 'x-gzip', 'deflate', 'br', ...(decodesZstd ? ['zstd'] : [])];
}

/** The runtime of the web middleware where `fetch()` decodes a body but keeps the headers of the encoded payload. */
function createDecodingFetchRuntime(staleEncodings: string[]): GatewayRuntime {
	const dropStaleEncodingHeaders = async (
		response: Response,
		{ clientSignal }: { clientSignal: AbortSignal },
	): Promise<Response> => {
		response = keepBodyReadable(response);
		const encoding = response.headers.get('content-encoding')?.toLowerCase();
		if (!encoding || !staleEncodings.includes(encoding)) return response;

		let body: ReadableStream | null = response.body;
		// Only a response that comes from fetch() has a url. One that an app built can be encoded, or be rebuilt from a
		// decoded one: its first bytes tell, except for br.
		if (!response.url) {
			const isEncoded = SIGNATURES[encoding];
			if (!body || !isEncoded || response.status === 206) return response;
			const peeked = await peek(body, 4, clientSignal);
			if (isEncoded(peeked.head)) return new Response(peeked.body, response);
			body = peeked.body;
		}

		const decodedResponse = new Response(body, response);
		dropOriginalBodyHeaders(decodedResponse.headers);
		return decodedResponse;
	};

	return {
		prepareRequest(request, { wfDecompress }) {
			// The app may answer this request itself, and then nothing decodes html that it compressed. So ask it for
			// uncompressed html.
			// A range of a compressed body can't be decoded by itself, but fetch() tries to: Deno fails, and Node.js returns an
			// empty body.
			if (wfDecompress || request.headers.has('range')) request.headers.set('accept-encoding', 'identity');
		},
		async sendRequest(request, init) {
			// fetch() decodes these, whatever the client accepts
			if (init.wfDecompress) request.headers.set('accept-encoding', 'gzip, br');
			return dropStaleEncodingHeaders(await webRuntime.sendRequest(request, init), init);
		},
		receiveAppResponse: dropStaleEncodingHeaders,
	};
}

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
 * Response headers that validate a response's html. Those of the app shell don't describe a page with a fragment pierced
 * into it, so a client that revalidates with them would keep a stale fragment. Those of a failed fragment don't describe
 * the error message shown in its place. See https://github.com/web-fragments/web-fragments/issues/358
 */
const VALIDATOR_HEADERS = ['etag', 'last-modified'];

let warnedAboutAppShell304 = false;

/**
 * What the gateway made from a client's request, by that request. On Node.js, a `Request` that was made from another one
 * follows its signal through a weak reference. So a function that gave its work to `request.signal` only learns that the
 * client left if the requests in between are still in memory.
 *
 * The Node.js adapter adds an entry for each request, and deletes it once the response is closed. Without that, Node.js
 * never releases them: it holds on to the client's signal until every request that follows it is garbage collected.
 */
export const requestsInUse = new WeakMap<Request, unknown[]>();

const MAX_DUPLICATE_ERRORS = 100;

/** The answer to a request in the directory of a fragment that the gateway doesn't know. */
function unknownFragmentResponse(fragmentId: string | null): Response {
	const message = fragmentId ? `No fragment is registered with the id ${quote(fragmentId)}` : 'Unknown fragment';
	return new Response(message, {
		status: 404,
		headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-web-fragment-id': '<none>' },
	});
}

/**
 * The answer to a call or soft navigation whose X-Web-Fragment-Id header names a fragment that isn't registered. See
 * specs/request-routing.md, rule 9.
 */
function unknownFragmentIdHeaderResponse(fragmentId: string): Response {
	return new Response(
		`No fragment is registered with the id ${quote(fragmentId)}, which the X-Web-Fragment-Id header of this request` +
			' names. Register a fragment for every `fragment-id` that is used in a page.',
		{
			status: 404,
			headers: {
				'content-type': 'text/plain;charset=UTF-8',
				'x-web-fragment-id': '<none>',
				// the same url can be a fragment's call or the app shell's, so a cache must not reuse this answer for them
				vary: 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
			},
		},
	);
}

/**
 * Creates middleware for handling web-based fragment rendering, for runtimes with the fetch API: Cloudflare Workers,
 * Netlify Edge Functions and Service Workers.
 *
 * On a Node.js server, use `getNodeMiddleware()` from `web-fragments/gateway/node` instead. `fetch()` on Node.js decodes
 * every compressed response, so what passes through this middleware reaches the client uncompressed.
 *
 * In a Service Worker, the middleware adapts to the browser: it sees requests before the browser adds the Fetch
 * Metadata headers, so it identifies them by `Request.destination`, and it fetches fragments as a browser does (as CORS
 * requests that follow redirects).
 *
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings. Without a `mode`, the middleware runs
 * in production mode.
 * @returns {Function} - A middleware function for processing web requests.
 */
export function getWebMiddleware(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions = {},
): (request: Request, next: (request?: Request) => Promise<Response>) => Promise<Response> {
	const staleEncodings = getStaleEncodings();
	const runtime = staleEncodings.length ? createDecodingFetchRuntime(staleEncodings) : webRuntime;
	const middleware = createGatewayMiddleware(gateway, options, runtime);

	return (request, next) =>
		middleware(request, async (shellRequest, intent = {}) => {
			// A request with a body can't be copied, because its body can be read only once.
			if (intent.wfDecompress && runtime !== webRuntime && isBodilessMethod(request.method)) {
				shellRequest = new Request(shellRequest ?? request);
				runtime.prepareRequest(shellRequest, intent);
			}
			// next() is the user's function, so it never gets the gateway's intent
			const response = await (shellRequest ? next(shellRequest) : next());
			// what isn't rewritten is passed on as it is
			return intent.wfDecompress && runtime !== webRuntime ? keepBodyReadable(response) : response;
		});
}

/**
 * Creates the gateway middleware for a runtime. `getWebMiddleware()` and `getNodeMiddleware()` are built on it.
 * Internal, not public API.
 */
export function createGatewayMiddleware(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions = {},
	runtime: GatewayRuntime,
): GatewayMiddleware {
	const inServiceWorker = isServiceWorker();
	const { additionalHeaders = {}, mode = 'production', stubAllIframes = false }: FragmentMiddlewareOptions = options;

	if (stubAllIframes) {
		console.warn(
			'\x1b[33m Web Fragments gateway warning: the `stubAllIframes` middleware option is deprecated and will be removed' +
				' in 1.0. It serves the reframed stub to every iframe of a fragment, so a fragment can not embed its own' +
				' pages in iframes. Turn it off once every host page runs a `<web-fragment>` that marks the request of its reframed iframe with `?__wf=reframed`. \x1b[0m',
		);
	}

	/** The errors about duplicate elements logged so far. Requests control their paths, so there is a limit. */
	const loggedDuplicateErrors = new Set<string>();
	function logDuplicateError(message: string) {
		if (loggedDuplicateErrors.has(message) || loggedDuplicateErrors.size >= MAX_DUPLICATE_ERRORS) return;
		loggedDuplicateErrors.add(message);
		console.error(message);
	}

	urlPatternLoader.preload();

	return async (request, next) => {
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
		let requestType = identifyRequestType(request);
		// reframed marks the url of its own iframe (see isReframedIframeRequest), but routes don't know about the marker
		const matchedFragment = gateway.matchRequestToFragment(
			`${pathname}${removeReframedIframeMarker(search)}`,
			requestFragmentId,
			requestType,
		);
		// the app shell often answers every request with its html, which would hide the mistake
		if (!matchedFragment && isInFragmentDirectory(pathname)) {
			return unknownFragmentResponse(fragmentIdOfDirectory(pathname));
		}
		if (!matchedFragment && gateway.isUnknownFragmentRequest(pathname, requestFragmentId, requestType)) {
			return unknownFragmentIdHeaderResponse(requestFragmentId!);
		}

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
			// A fragment's fetch() of the same url goes to the fragment, so a cache must not answer it with this response.
			// See specs/request-routing.md#caching
			if (requestType === 'data') appendVary(appShellResponse.headers, 'x-web-fragment-id');
			return appShellResponse;
		}

		// Only the fragment knows what's in its directory, and it isn't always html. So don't pierce it into the app shell,
		// which has no page for this url either.
		if (requestType === 'navigation' && isInFragmentDirectory(pathname)) requestType = 'fragment-page';

		/**
		 * Handle requests of the reframed iframe
		 * ----------------------------
		 *
		 * If this request was initiated by the reframed iframe, return a stub document.
		 * reframed marks the url of its iframe, since an iframe can't send custom headers. A nested iframe, one that
		 * the fragment embeds in its own page, gets the fragment's page, like any other asset of the fragment.
		 *
		 * Reframed has to set the iframe's `src` to the fragment URL to have its `document.location` reflect the correct value (and also avoid same-origin policy restrictions).
		 *
		 * However, we don't want the iframe's document to actually contain the fragment's content; we're only using it as an isolated execution context. Returning a stub document here is our workaround to that problem.
		 */
		if (isReframedIframeRequest(requestType, search) || (stubAllIframes && requestType === 'iframe')) {
			// The title below is used be reframed to detect gateway misconfiguration. See reframed.ts
			const fragmentRealmHeaders = matchedFragment.fragmentRealmHeaders ?? matchedFragment.iframeHeaders;
			// Tells reframed not to load a script of its own that the policy could block, see fragment-document.ts
			const hasPolicy = Object.keys(fragmentRealmHeaders ?? {}).some((name) => /^content-security-policy/i.test(name));
			const policyMark = hasPolicy ? '<meta name="web-fragments:csp">' : '';
			return new Response(`<!doctype html><title>Web Fragments: reframed</title>${policyMark}`, {
				// !!! Important: the header name must be Camel-Cased for overriding via fragmentRealmHeaders to work !!!
				headers: {
					'Content-Type': 'text/html;charset=UTF-8',
					Vary: 'sec-fetch-dest',
					'X-Web-Fragment-Id': matchedFragment.fragmentId,
					// cache the response for 1 hour and then revalidate in the background just in case we need to make some changes to the served content in the future
					'Cache-Control': 'max-age=3600, public, stale-while-revalidate=31536000',
					...fragmentRealmHeaders,
				},
			});
		}

		// The gateway rewrites the html of pierced fragments and of soft navigations, so it has to arrive decoded. Every
		// other fragment response is passed through.
		const fragmentIntent: DecompressIntent =
			requestType === 'navigation' || requestType === 'soft-navigation' ? { wfDecompress: true } : {};

		// Forward the request to the fragment endpoint
		const fragmentResponsePromise =
			// but only if we are about to pierce, or are proxying the request to the fragment endpoint
			matchedFragment.piercing || requestType !== 'navigation'
				? fetchFragment(request, requestType, matchedFragment, fragmentIntent, additionalHeaders)
				: undefined; //Promise.reject('Unexpected fragment request');
		// The fragment can fail while the gateway still waits for the app shell. The failure is handled once it's needed,
		// so don't let it become an unhandled rejection until then, which can terminate the process.
		fragmentResponsePromise?.catch(() => {});

		/**
		 * Handle SSR request from a hard navigation
		 * ----------------------------
		 *
		 * For hard navigations we need to combine the appShell response with fragment response.
		 */
		if (requestType === 'navigation') {
			// The fragment response isn't needed if the app shell fails or isn't pierced. Release it then.
			const discardFragmentResponse = () => {
				fragmentResponsePromise?.then(
					(response) => response.body?.cancel().catch(() => {}),
					() => {},
				);
			};
			// Nothing reads the fragment's response while the gateway waits for the app shell. Aborting the request may not
			// end it: an endpoint function that calls fetch() can do so with a request that doesn't follow the client's signal.
			request.signal.addEventListener('abort', discardFragmentResponse, { once: true });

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
				// the gateway rewrites the app shell's html when it pierces a fragment into it, so it has to arrive decoded
				originalNextResponse = await next(appShellRequest, matchedFragment.piercing ? { wfDecompress: true } : {});
			} catch (error) {
				discardFragmentResponse();
				throw error;
			}
			if (isOpaqueResponse(originalNextResponse)) {
				discardFragmentResponse();
				return originalNextResponse;
			}
			const appShellResponse = new Response(originalNextResponse.body, originalNextResponse);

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
			if (!matchedFragment.piercing || !canBePierced(appShellResponse)) {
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
				.catch(handleFetchErrors)
				.then((piercedResponse) => {
					// the headers to forward come from the response that is pierced: the fragment's, or its onEndpointFetchError fallback
					piercedFragmentHeaders = piercedResponse.headers;
					return piercedResponse;
				})
				.then(stripDoctype)
				.then(prefixHtmlHeadBody)
				.then(neutralizeScriptAndLinkTags)
				.then((fragmentResponse) =>
					embedFragmentIntoShellApp({
						appShellResponse,
						fragmentResponse,
						fragmentConfig: matchedFragment,
						pathname,
						gateway: gateway,
						clientSignal: request.signal,
					}),
				)
				.then((combinedResponse) => {
					// The app shell's validators describe the app shell alone, not the page with the fragment pierced into it.
					// A client that revalidated the page with them would get a 304 and keep a stale fragment.
					VALIDATOR_HEADERS.forEach((name) => combinedResponse.headers.delete(name));
					dropOriginalBodyHeaders(combinedResponse.headers);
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
				// A soft navigation shows the same error html as a pierced page. Assets and data requests always get the
				// fragment's real response.
				if (requestType === 'soft-navigation' && response.status >= 400) throw response;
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
			const fragmentSoftNavResponse = new Response(fragmentResponse.body, fragmentResponse);
			dropOriginalBodyHeaders(fragmentSoftNavResponse.headers);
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
			if (matchedFragment.nestedIframeLoadTimeout !== undefined) {
				fragmentSoftNavResponse.headers.set(
					'x-web-fragment-nested-iframe-load-timeout',
					String(matchedFragment.nestedIframeLoadTimeout),
				);
			}

			return prefixHtmlHeadBody(fragmentSoftNavResponse);
		}

		/**
		 * Handle Asset or Data request, or a page of the fragment in an iframe or opened by itself
		 * ----------------------------
		 *
		 * Simply pass through the fragment response. The body of a data request's response, such as JSON, a
		 * Server-Sent Events stream or html that the fragment fetches itself, isn't rewritten, whatever its type.
		 * See https://github.com/web-fragments/web-fragments/issues/405
		 */
		const fragmentAssetResponse = new Response(fragmentResponse.body, fragmentResponse);
		fragmentAssetResponse.headers.append('x-web-fragment-id', matchedFragment.fragmentId);
		// The gateway answers a navigation to the same url with the app shell, so caches must tell them apart.
		fragmentAssetResponse.headers.append('vary', 'sec-fetch-dest');
		if (requestType === 'data') {
			// Keep the browser from reusing a data response for a soft navigation to the same url, or for a request to
			// the same url that names another fragment in its X-Web-Fragment-Id header.
			fragmentAssetResponse.headers.append('vary', 'x-fragment-mode');
			fragmentAssetResponse.headers.append('vary', 'x-web-fragment-id');
		}

		return fragmentAssetResponse;

		async function handleFetchErrors(fragmentResponseOrError: Response | Error) {
			const { onEndpointFetchError = defaultOnEndpointFetchError } = matchedFragment!;

			// the client is gone, and took the request to the fragment endpoint with it: there is nobody to show an error to
			if (request.signal.aborted) {
				if (fragmentResponseOrError instanceof Response) fragmentResponseOrError.body?.cancel().catch(() => {});
				return new Response(null, { status: 499 });
			}

			if (!(fragmentResponseOrError instanceof Response)) {
				console.error(
					`WF Gateway: couldn't fetch fragment "${matchedFragment!.fragmentId}" for ${request.method} ${pathname}`,
					fragmentResponseOrError,
				);
			}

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

			let response: Response;
			try {
				// The app built this response, so on some runtimes it can be encoded, or carry stale encoding headers. An
				// overriding response is served as it is, and one that takes the fragment's place is rewritten like the fragment.
				response =
					onEndpointFetchErrorResponse.response === fragmentResponseOrError
						? // the handler chose the fragment's own response, which was received already
							fragmentResponseOrError
						: await runtime.receiveAppResponse(
								// the app may have built this response from a fragment endpoint's response
								dropReservedHeaders(onEndpointFetchErrorResponse.response),
								{ ...(overrideResponse ? {} : fragmentIntent), clientSignal: request.signal },
							);
			} catch (error) {
				console.error(
					`WF Gateway: can't use the onEndpointFetchError response of fragment "${matchedFragment!.fragmentId}". ` +
						'Using the defaultOnEndpointFetchError handler instead',
					error,
				);
				return (await defaultOnEndpointFetchError(request, fragmentResponseOrError)).response;
			} finally {
				// Release the fragment's error response unless the handler reads it or passes its body on. Otherwise an unread
				// body holds on to its connection to the fragment endpoint.
				if (
					fragmentResponseOrError instanceof Response &&
					fragmentResponseOrError.body !== onEndpointFetchErrorResponse.response.body &&
					!fragmentResponseOrError.body?.locked
				) {
					fragmentResponseOrError.body?.cancel().catch(() => {});
				}
			}

			if (overrideResponse) throw response;
			return response;
		}

		async function defaultOnEndpointFetchError(fragmentRequest: Request, fragmentResponseOrError: Response | Error) {
			const failedResponse = fragmentResponseOrError instanceof Response ? fragmentResponseOrError : undefined;
			// The app didn't handle this response, and production mode doesn't show it: say in the log why the fragment failed.
			// handleFetchErrors() has already logged an exception.
			if (failedResponse) {
				console.error(
					`WF Gateway: fragment "${matchedFragment!.fragmentId}" answered ${request.method} ${pathname} with HTTP ${failedResponse.status}`,
				);
			}

			// Keep the endpoint's headers that the app asked for, such as a Set-Cookie that ends a session on a 401, except for
			// the ones that describe the body that the error message replaces.
			const headers = new Headers();
			if (failedResponse) forwardFragmentHeaders(failedResponse.headers, headers, matchedFragment!);
			[...ORIGINAL_BODY_HEADERS, ...VALIDATOR_HEADERS].forEach((name) => headers.delete(name));
			headers.set('content-type', 'text/html;charset=UTF-8');

			return {
				response: new Response(
					mode === 'development'
						? await renderDevelopmentError(fragmentRequest, fragmentResponseOrError)
						: "<p>Sorry, something went wrong, and this content can't be shown right now.</p>",
					{
						// <web-fragment> reports the status of a failed soft navigation in its error event
						status: failedResponse && failedResponse.status >= 400 ? failedResponse.status : 500,
						headers,
					},
				),
				overrideResponse: false,
			};
		}

		/**
		 * Renders what a developer needs to find out why a fragment failed, with the headers and the source of the endpoint's
		 * response in collapsed code blocks. The source is escaped, so the scripts and styles of an error page don't affect
		 * the page. It contains internals, such as the endpoint and stack traces, so don't serve it in production mode.
		 */
		async function renderDevelopmentError(fragmentRequest: Request, fragmentResponseOrError: Response | Error) {
			const { fragmentId, endpoint } = matchedFragment!;
			const details = [
				'Failed to fetch fragment!',
				`Fragment: ${fragmentId}`,
				`Endpoint: ${typeof endpoint === 'function' ? 'a fetch function' : redactCredentials(endpoint)}`,
				`Request: ${fragmentRequest.method} ${fragmentRequest.url}`,
			];

			if (!(fragmentResponseOrError instanceof Response)) {
				details.push(`Internal exception: ${fragmentResponseOrError}`);
				const stack = (fragmentResponseOrError as Error | undefined)?.stack;
				return `<p>${details.map(escapeHtml).join('<br>')}</p>${stack ? `<pre>${escapeHtml(stack)}</pre>` : ''}`;
			}

			const { status, statusText, headers } = fragmentResponseOrError;
			details.push(`Response: HTTP ${status} ${statusText}`.trim());
			if (status >= 300 && status < 400 && headers.has('location'))
				details.push(`Location: ${headers.get('location')}`);
			// don't make the values of HttpOnly cookies readable for scripts
			const headerLines = [...headers].map(
				([name, value]) => `${name}: ${name === 'set-cookie' ? value.replace(/=[^;]*/, '=…') : value}`,
			);
			const collapsed = (summary: string, source: string) =>
				source && `<details><summary>${summary}</summary><pre><code>${escapeHtml(source)}</code></pre></details>`;
			return (
				`<p>${details.map(escapeHtml).join('<br>')}</p>` +
				collapsed('Response headers', headerLines.join('\n')) +
				collapsed('Response body', await readErrorBody(fragmentResponseOrError))
			);
		}

		/** Reads the body of a failed response. Never throws, because there is no other error message to fall back to. */
		async function readErrorBody(response: Response): Promise<string> {
			// an onEndpointFetchError that failed may have read the body already
			if (response.bodyUsed) return '';
			try {
				return await response.text();
			} catch (error) {
				return `The response body can't be shown: ${String(error)}`;
			}
		}
	};

	/**
	 * Fetches a fragment from a specified endpoint.
	 *
	 * @param {Request} originalRequest - The original request object.
	 * @param {FragmentRequestType} requestType - The type of the original request.
	 * @param {FragmentConfig} fragmentConfig - Configuration containing the fragment endpoint.
	 * @param {Record<string, string>} additionalHeaders - Additional headers to include in the request.
	 * @returns {Promise<Response>} - The fetched fragment response.
	 */
	async function fetchFragment(
		originalRequest: Request,
		requestType: FragmentRequestType,
		fragmentConfig: FragmentConfig,
		intent: DecompressIntent,
		additionalHeaders: HeadersInit = {},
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

		// The gateway needs all of the html it rewrites, so don't let the fragment answer with a part of it.
		if (intent.wfDecompress) {
			fragmentReq.headers.delete('range');
			fragmentReq.headers.delete('if-range');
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
		//       custom logic so that we avoid returning full html documents if the header is
		//       not set to 'document'
		fragmentReq.headers.set('sec-fetch-dest', 'empty');

		// Add a header for signaling embedded mode
		fragmentReq.headers.set('x-fragment-mode', 'embedded');

		// The client's Accept-Encoding goes to the fragment as it is, unless the gateway is going to rewrite the response,
		// and the runtime doesn't hand over a decoded body by itself.
		runtime.prepareRequest(fragmentReq, intent);
		const acceptEncoding = fragmentReq.headers.get('accept-encoding');

		// make the request and ensure we don't follow redirects
		// redirects should be sent all the way to the client, which can then decide to follow them or not
		// this ensures that window.location is updated in the reframed iframe if the fragment returns a redirect
		// A Service Worker can't pass a redirect on (fetch() turns it into an opaque response) unless it answers a
		// navigation, so there it handles redirects the way the original request asked for.
		const redirect = inServiceWorker ? originalRequest.redirect : 'manual';

		// an endpoint function either answers the request itself, or says which request the gateway should send
		requestsInUse.get(originalRequest)?.push(fragmentReq);
		const endpointResult = typeof endpoint === 'function' ? await endpoint(fragmentReq, { redirect }) : fragmentReq;
		const requestOrResponse =
			typeof endpoint === 'function'
				? await resolveEndpointResult(endpointResult, fragmentReq, fragmentConfig.fragmentId)
				: fragmentReq;
		requestsInUse.get(originalRequest)?.push(endpointResult, requestOrResponse);
		const requestToSend = requestOrResponse instanceof Request ? requestOrResponse : undefined;
		if (requestToSend) {
			// The response goes to the client in the encoding it arrives in, or the gateway decodes it. So what the function
			// asks for doesn't apply: only what the client accepts, or what the gateway can decode.
			if (acceptEncoding === null) requestToSend.headers.delete('accept-encoding');
			else requestToSend.headers.set('accept-encoding', acceptEncoding);
		}

		const fetchedResponse =
			requestOrResponse instanceof Request
				? await runtime.sendRequest(requestOrResponse, { ...intent, redirect, clientSignal: originalRequest.signal })
				: await runtime.receiveAppResponse(requestOrResponse, { ...intent, clientSignal: originalRequest.signal });

		if (inServiceWorker && fetchedResponse.redirected) {
			const sentUrl = requestToSend ? new URL(requestToSend.url) : requestUrl;
			return redirectThroughServiceWorker(fetchedResponse, sentUrl, requestUrl);
		}

		return dropReservedHeaders(fetchedResponse);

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
		clientSignal,
	}: {
		appShellResponse: Response;
		fragmentResponse: Response;
		fragmentConfig: FragmentConfig;
		gateway: FragmentGatewayConfig;
		pathname: string;
		/** aborted once the client leaves */
		clientSignal: AbortSignal;
	}) {
		const { fragmentId, piercingClassNames = [], exportNamedIframes, nestedIframeLoadTimeout } = fragmentConfig;
		// tells <web-fragment-host> the fragment's exportNamedIframes config, see FragmentConfig
		const exportNamedIframesAttr =
			exportNamedIframes === undefined ? '' : ` export-named-iframes="${exportNamedIframes}"`;
		// the same for nestedIframeLoadTimeout
		const nestedIframeLoadTimeoutAttr =
			nestedIframeLoadTimeout === undefined ? '' : ` nested-iframe-load-timeout="${nestedIframeLoadTimeout}"`;

		// HTMLRewriter takes the fragment's body as a stream, and writes it into the app shell as it arrives. The page
		// starts with the app shell's first bytes, and the gateway never holds a whole response in memory.
		// See https://github.com/web-fragments/web-fragments/pull/104 and https://github.com/web-fragments/web-fragments/issues/373
		// A fragment that fails after its headers arrived aborts the page. Nothing else would say why: log it.
		// A client that leaves aborts the request to the fragment too. That is routine, and not the fragment's failure.
		const logFragmentError = (error: unknown) => {
			if (clientSignal.aborted) return;
			console.error(`WF Gateway: the response of fragment "${fragmentId}" failed, aborted the page`, error);
			markAsLogged(error);
		};
		const fragmentHost = streamOf.bind(
			null,
			logFragmentError,
		)`<web-fragment-host class="${piercingClassNames.join(' ')}" fragment-id="${fragmentId}"${exportNamedIframesAttr}${nestedIframeLoadTimeoutAttr} data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${fragmentResponse.body ?? ''}</wf-document><wf-end hidden></wf-end></template></web-fragment-host>`;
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

		// The fragment's response is of no use once the app shell fails, or the client goes away. The first comes out of the
		// app shell's body, and the second cancels the page. The rewriter alone would cancel neither while it waits for the
		// fragment's next chunk, so a fragment that has gone quiet would keep its connection.
		const appShellBody = appShellResponse.body && onSettled(appShellResponse.body, () => fragmentHost.discard());

		// an app shell without a body has no place for the fragment either, and nothing for the rewriter to go through
		if (!appShellBody) fragmentHost.discard();

		const page = new HTMLRewriter()
			.on('head', {
				element(element) {
					element.prepend(
						// Inject WF stylesheet
						// Since fragments will most likely contain other block elements, WF related elements should be blocks themselves by default
						// The attribute tells the elements to wait for the fragment, if they start before it has arrived.
						// prettier-ignore
						`<style data-wf-pierced="${escapeHtml(fragmentId)}">${WF_HOST_STYLES}</style>`,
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

		return new Response(page.body && onSettled(page.body, () => fragmentHost.discard()), page);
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

/** Whether a fragment can be pierced into an app shell response. An error page or a response that isn't html can't. */
export function canBePierced(appShellResponse: Response): boolean {
	return appShellResponse.ok && Boolean(appShellResponse.headers.get('content-type')?.startsWith('text/html'));
}

/** Headers that describe the exact bytes of a body, or offer parts of it. */
const ORIGINAL_BODY_HEADERS = [
	// A rewritten body is decoded. With this header, workerd would encode it again without flushing, and hold the html
	// back until the end. Without it, Cloudflare's edge compresses the html, and streams.
	'content-encoding',
	'content-length',
	'content-digest',
	'repr-digest',
	'digest',
	'content-md5',
	'accept-ranges',
];

/**
 * Makes the headers of a response whose html the gateway rewrites describe the rewritten html: drops the ones that only
 * fit the original bytes, and weakens a strong ETag. Applies to a HEAD and a 304 response too, since those describe the
 * response to a GET.
 */
function dropOriginalBodyHeaders(headers: Headers) {
	ORIGINAL_BODY_HEADERS.forEach((name) => headers.delete(name));
	const etag = headers.get('etag');
	if (etag && !etag.startsWith('W/')) headers.set('etag', `W/${etag}`);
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
 * Rewrites html so that any <html>, <head>, and <body> tags are replaced with <wf-html>, <wf-head>, and <wf-body> tags.
 *
 * DOM doesn't allow duplicates of these three elements in the document, and the main document already contains them.
 *
 * We need to replace these tags, to prevent the DOM from silently dropping them when the content is added to the main document.
 *
 * @param {Response} fragmentResponse response to rewrite
 * @returns {Response} rewritten response
 */
export function prefixHtmlHeadBody(fragmentResponse: Response): Response {
	return new HTMLRewriter()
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
		.transform(fragmentResponse);
}

/** The types of a `<script>` that make it a classic script. Without a type, it's one too. */
const JAVASCRIPT_TYPE = /^\s*(text|application)\/(x-)?(javascript|ecmascript)\s*$/i;

/**
 * Rewrites html so that any script tags and script preload/prefetch links become inert and don't execute, and the
 * nested iframes below a parser-blocking script don't load.
 *
 * reframed runs the scripts once the fragment's html is parsed. In a document, an iframe loads only after the
 * parser-blocking scripts above it have run, which can then listen for its first message. So reframed loads these nested
 * iframes when it's their turn (see held-back-nested-iframes.ts).
 *
 * @param {Response} fragmentResponse response to rewrite
 * @returns {Response} rewritten response
 */
export function neutralizeScriptAndLinkTags(fragmentResponse: Response): Response {
	let afterBlockingScript = false;
	// The contents of a <template> aren't part of the page, and those of a <noscript> only are if there are no scripts.
	let inertDepth = 0;

	return new HTMLRewriter()
		.on('template, noscript', {
			element(element: any) {
				inertDepth++;
				element.onEndTag(() => {
					inertDepth--;
				});
			},
		})
		.on('iframe', {
			element(element: any) {
				if (!afterBlockingScript || inertDepth > 0) return;
				// an empty iframe has nothing to wait for, and is complete as soon as it's parsed
				if (!element.hasAttribute('srcdoc') && /^\s*(about:blank.*)?$/i.test(element.getAttribute('src') ?? '')) return;
				// without onload, because the browser loads an empty page into the iframe until it gets its url
				for (const name of ['onload', 'srcdoc', 'src']) {
					const value = element.getAttribute(name);
					if (value === null) continue;
					element.setAttribute(`data-inert-${name}`, value);
					element.removeAttribute(name);
				}
			},
		})
		.on('link', {
			element(element: any) {
				const linkType = element.getAttribute('rel');
				// what the fragment's DOM shows is loaded by the main document, so that needs no change
				const as = element.getAttribute('as')?.toLowerCase();
				if (linkType?.toLowerCase() === 'preload' && ['font', 'image', 'style', 'track'].includes(as)) return;
				const linkTypes = linkType?.toLowerCase().split(/\s+/) ?? [];
				if (['preload', 'prefetch', 'modulepreload'].some((type) => linkTypes.includes(type))) {
					element.setAttribute(
						'rel',
						linkType.replace(/(^|\s)(preload|prefetch|modulepreload)(?=\s|$)/gi, '$1inert-$2'),
					);
				}
			},
		})
		.on('script', {
			element(element: any) {
				const scriptType = element.getAttribute('type');
				const isClassicScript = !scriptType || JAVASCRIPT_TYPE.test(scriptType);
				const runsLater =
					element.hasAttribute('src') && (element.hasAttribute('async') || element.hasAttribute('defer'));
				if (isClassicScript && !runsLater && !element.hasAttribute('nomodule') && inertDepth === 0) {
					afterBlockingScript = true;
				}
				if (scriptType !== null) {
					element.setAttribute('data-script-type', scriptType);
				}
				element.setAttribute('type', 'inert');
				// tells the browser part that the end tag of an inline script has arrived, see pierced-html.ts
				const async = element.getAttribute('async');
				if (async !== null && !element.hasAttribute('src')) {
					element.setAttribute('data-script-async', async);
					element.removeAttribute('async');
				}
			},
		})
		.transform(new Response(fragmentResponse.body, fragmentResponse));
}

/**
 * Appends the headers listed in the fragment's `forwardFragmentHeaders` from a fragment response to the response that
 * takes its place: the combined response of a pierced page, or the default error message. A header the fragment response
 * doesn't have isn't added.
 * @param {Headers} fragmentHeaders - The headers of the fragment response.
 * @param {Headers} combinedHeaders - The headers of the response to add them to.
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

/** Adds a header name to `Vary`, unless it's there already or `Vary` is `*`. */
function appendVary(headers: Headers, name: string) {
	const vary = headers.get('vary');
	const names = vary?.split(',').map((value) => value.trim().toLowerCase()) ?? [];
	if (!names.includes(name) && !names.includes('*')) headers.append('vary', name);
}
