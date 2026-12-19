/**
 * The middleware provides support for Web request-response handling using fetch-like behavior, and for Node.js native http request and responses object, including using Connect framework, via the imported adaptor.
 */

import { FragmentGateway, FragmentMiddlewareOptions, FragmentConfig, FragmentGatewayConfig } from '../fragment-gateway';
import { HTMLRewriter } from '@web-fragments/html-rewriter';
import { WF_DOCUMENT_STYLES, WF_HOST_STYLES } from '../default-styles';
import { FragmentRequestType, identifyRequestType } from '../request-type';

/**
 * What the gateway needs from whoever fetches a response for it. Internal, not public API.
 */
export interface DecodeIntent {
	/**
	 * `true`: the gateway will rewrite the response, so its body has to arrive decoded (pierced and soft navigations).
	 * Left out: the gateway passes the response through (assets, data requests, an app shell that isn't pierced).
	 */
	wfDecode?: boolean;
}

/**
 * Fetches a response from a fragment. The gateway builds one for every fragment: around `fetch()` for a URL endpoint,
 * and around the user's function for a function endpoint. Internal, not public API.
 */
export type EndpointFetcher = (request: Request, intent?: DecodeIntent) => Promise<Response>;

/**
 * What a runtime's middleware supplies to the gateway. The gateway itself has no compression code. It follows one
 * rule: a body it asked to rewrite (`wfDecode: true`) arrives decoded. On workerd and in a service worker the runtime
 * sees to that, so the defaults here ignore the intent. On Node.js, `getNodeMiddleware()` supplies functions that act
 * on it. Internal, not public API.
 */
export interface GatewayRuntime {
	/** Builds the function that fetches a fragment's responses. */
	createEndpointFetcher(fragmentConfig: FragmentConfig): EndpointFetcher;
	/** Receives the response that the app built in a fragment's `onSsrFetchError`, which may be encoded too. */
	receiveFallbackResponse(response: Response, intent: DecodeIntent): Response | Promise<Response>;
}

/** The middleware that `createGatewayMiddleware()` returns: its `next()` takes the gateway's intent as well. */
export type GatewayMiddleware = (
	request: Request,
	next: (request?: Request, intent?: DecodeIntent) => Promise<Response>,
) => Promise<Response>;

const webRuntime: GatewayRuntime = {
	createEndpointFetcher({ endpoint }) {
		// A function endpoint can be something like `app.fetch`, which takes its own second argument, so the intent is
		// never passed on to it.
		// The redirect mode keeps redirects from being followed: they go all the way to the client, which can then decide
		// to follow them or not. This ensures that window.location is updated in the reframed iframe if the fragment
		// returns a redirect.
		return (request) => (typeof endpoint === 'function' ? endpoint : globalThis.fetch)(request, { redirect: 'manual' });
	},
	receiveFallbackResponse: (response) => response,
};

// The only thing the gateway still checks the runtime for: two workarounds for local development with Miniflare.
// navigator.userAgent needs the global_navigator compat flag (default since 2022-03-21).
const isWorkerd = () => globalThis.navigator?.userAgent === 'Cloudflare-Workers';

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

/**
 * Creates middleware for handling web-based fragment rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - A middleware function for processing web requests.
 */
export function getWebMiddleware(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions = {},
): (request: Request, next: (request?: Request) => Promise<Response>) => Promise<Response> {
	const middleware = createGatewayMiddleware(gateway, options);
	// next() is the user's function, so it never gets the gateway's intent
	return (request, next) => middleware(request, (shellRequest) => (shellRequest ? next(shellRequest) : next()));
}

/**
 * Creates the gateway middleware for a runtime. `getWebMiddleware()` and `getNodeMiddleware()` are built on it.
 * Internal, not public API.
 */
export function createGatewayMiddleware(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions = {},
	runtime: GatewayRuntime = webRuntime,
): GatewayMiddleware {
	const { additionalHeaders = {}, mode = 'development' }: FragmentMiddlewareOptions = options;
	const endpointFetchers = new WeakMap<FragmentConfig, EndpointFetcher>();

	return async (request, next) => {
		const { pathname, search = '' } = new URL(request.url);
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

		// The gateway rewrites the html of pierced fragments and of soft navigations, so it has to arrive decoded. Every
		// other fragment response is passed through.
		const fragmentIntent: DecodeIntent =
			requestType === 'navigation' || requestType === 'soft-navigation' ? { wfDecode: true } : {};

		// Forward the request to the fragment endpoint
		const fragmentResponsePromise =
			// but only if we are about to pierce, or are proxying the request to the fragment endpoint
			matchedFragment.piercing || requestType !== 'navigation'
				? fetchFragment(request, requestType, matchedFragment, fragmentIntent, additionalHeaders, mode)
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
				// the gateway rewrites the app shell's html when it pierces a fragment into it, so it has to arrive decoded
				originalNextResponse = await next(appShellRequest, matchedFragment.piercing ? { wfDecode: true } : {});
			} catch (error) {
				discardFragmentResponse();
				throw error;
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
				.catch(handleFetchErrors)
				.then((piercedResponse) => {
					// the headers to forward come from the response that is pierced: the fragment's, or its onSsrFetchError fallback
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

		// There is no app shell to embed an error response into, so serve it even if onSsrFetchError asked to override.
		const fragmentResponse = await fragmentResponsePromise!.catch((error) =>
			handleFetchErrors(error).catch((response) => {
				if (response instanceof Response) return response;
				throw response;
			}),
		);

		/**
		 * Handle SSR request from a soft navigation
		 * ----------------------------
		 *
		 * Pass through the fragment response with its <html>, <head> and <body> tags prefixed, and append the vary
		 * header to prevent BFCache issues.
		 */
		if (requestType === 'soft-navigation') {
			const fragmentSoftNavResponse = new Response(fragmentResponse.body, fragmentResponse);
			fragmentSoftNavResponse.headers.append('vary', 'sec-fetch-dest');
			// a data request for the same url has the same Sec-Fetch-Dest, but gets the fragment's response unchanged
			fragmentSoftNavResponse.headers.append('vary', 'x-fragment-mode');
			fragmentSoftNavResponse.headers.append('x-web-fragment-id', matchedFragment.fragmentId);
			// Tells the browser the fragment's exportNamedIframes config, see FragmentConfig. Only the gateway config decides,
			// so drop a header that the fragment sent itself.
			if (matchedFragment.exportNamedIframes === undefined) {
				fragmentSoftNavResponse.headers.delete('x-web-fragment-export-named-iframes');
			} else {
				fragmentSoftNavResponse.headers.set(
					'x-web-fragment-export-named-iframes',
					String(matchedFragment.exportNamedIframes),
				);
			}

			return prefixHtmlHeadBody(fragmentSoftNavResponse);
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
			// Keep the browser from reusing a data response for a navigation or a soft navigation to the same url.
			fragmentAssetResponse.headers.append('vary', 'sec-fetch-dest');
			fragmentAssetResponse.headers.append('vary', 'x-fragment-mode');
		}

		if (
			mode === 'development' &&
			isWorkerd() &&
			['gzip', 'br'].includes(fragmentAssetResponse.headers.get('content-encoding')!)
		) {
			// Miniflare only: elsewhere an encoded body must keep its Content-Encoding.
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

		async function handleFetchErrors(fragmentResponseOrError: Response | Error) {
			const { endpoint, onSsrFetchError = defaultOnSsrFetchError } = matchedFragment!;

			let onSsrFetchErrorResponse;
			try {
				onSsrFetchErrorResponse = await onSsrFetchError(request, fragmentResponseOrError);
			} catch (error) {
				console.error('onSsrFetchError failed! Using defaultOnSsrFetchError handler instead', { cause: error });
				onSsrFetchErrorResponse = await defaultOnSsrFetchError(request, fragmentResponseOrError);
			}
			const { response, overrideResponse } = onSsrFetchErrorResponse;

			// The app built this response, so on some runtimes it can be encoded, or carry stale encoding headers. An
			// overriding response is served as it is, and one that takes the fragment's place is rewritten like the fragment.
			if (overrideResponse) throw await runtime.receiveFallbackResponse(response, {});
			return runtime.receiveFallbackResponse(response, fragmentIntent);
		}

		async function defaultOnSsrFetchError(fragmentRequest: Request, fragmentResponseOrError: Response | Error) {
			const fetchError = fragmentResponseOrError instanceof Response;
			return {
				response: new Response(
					mode === 'development'
						? `<p>Failed to fetch fragment!<br>
										Endpoint: ${matchedFragment!.endpoint}<br>
										Request: ${fragmentRequest.method} ${fragmentRequest.url}<br>
										${
											fetchError
												? `Response: HTTP ${fragmentResponseOrError.status} ${fragmentResponseOrError.statusText}${
														fragmentResponseOrError.status >= 300 &&
														fragmentResponseOrError.status < 400 &&
														fragmentResponseOrError.headers.has('location')
															? `<br> Location: ${fragmentResponseOrError.headers.get('location')}`
															: ''
													}<br>${await fragmentResponseOrError.text()}`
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
	 * @param {FragmentConfig} fragmentConfig - Configuration containing the fragment endpoint.
	 * @param {Record<string, string>} additionalHeaders - Additional headers to include in the request.
	 * @param {string} mode - The environment mode (e.g., 'development').
	 * @returns {Promise<Response>} - The fetched fragment response.
	 */
	async function fetchFragment(
		originalRequest: Request,
		requestType: FragmentRequestType,
		fragmentConfig: FragmentConfig,
		intent: DecodeIntent,
		additionalHeaders: HeadersInit = {},
		mode: string = 'development',
	): Promise<Response> {
		const { endpoint } = fragmentConfig;
		const requestUrl = new URL(originalRequest.url);

		// a function endpoint gets the request's own url, a URL endpoint is fetched from its own origin
		const fragmentReqUrl =
			typeof endpoint === 'function' ? requestUrl : new URL(`${requestUrl.pathname}${requestUrl.search}`, endpoint);

		let endpointFetcher = endpointFetchers.get(fragmentConfig);
		if (!endpointFetcher) {
			endpointFetcher = runtime.createEndpointFetcher(fragmentConfig);
			endpointFetchers.set(fragmentConfig, endpointFetcher);
		}

		const fetchingToPierce = requestType === 'navigation';

		/**
		 * A hard navigation with a request body, such as a form POST without JavaScript, belongs to the app shell,
		 * which owns the document. A body can be read only once, so the app shell gets the request with its body
		 * through next(), and the fragment to pierce renders the same URL with a GET, just like after a POST-redirect-GET.
		 * See https://github.com/web-fragments/web-fragments/issues/368
		 */
		const fragmentReq =
			fetchingToPierce && !isBodilessMethod(originalRequest.method)
				? new Request(fragmentReqUrl, {
						method: 'GET',
						headers: originalRequest.headers,
						signal: originalRequest.signal,
					})
				: new Request(fragmentReqUrl, originalRequest);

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

		if (mode === 'development' && isWorkerd() && fragmentReq.headers.get('accept-encoding')?.includes('zstd')) {
			// Miniflare only: zstd is not currently supported during local development
			// https://github.com/cloudflare/workers-sdk/issues/9522
			// so we set the accept-encoding to gzip and brotli
			fragmentReq.headers.set('Accept-Encoding', 'gzip, br');
		}

		// Apart from that workaround, the client's Accept-Encoding goes to the fragment as it is. Whoever fetches the
		// response acts on the intent where the runtime doesn't already hand over a decoded body.
		return endpointFetcher(fragmentReq, intent);

		// TODO: add timeout handling
		// return fetch(fragmentReq, { signal: abortController.signal }).finally(
		// 	() => timeoutTimer && clearTimeout(timeoutTimer),
		// );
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
	}: {
		appShellResponse: Response;
		fragmentResponse: Response;
		fragmentConfig: FragmentConfig;
		gateway: FragmentGatewayConfig;
	}) {
		const { fragmentId, piercingClassNames = [], exportNamedIframes } = fragmentConfig;
		// tells <web-fragment-host> the fragment's exportNamedIframes config, see FragmentConfig
		const exportNamedIframesAttr =
			exportNamedIframes === undefined ? '' : ` export-named-iframes="${exportNamedIframes}"`;

		// HTMLRewriter takes the fragment's body as a stream, and writes it into the app shell as it arrives. The page
		// starts with the app shell's first bytes, and the gateway never holds a whole response in memory.
		// See https://github.com/web-fragments/web-fragments/pull/104 and https://github.com/web-fragments/web-fragments/issues/373
		const fragmentHost = streamOf`<web-fragment-host class="${piercingClassNames.join(' ')}" fragment-id="${fragmentId}"${exportNamedIframesAttr} data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${fragmentResponse.body ?? ''}</wf-document></template></web-fragment-host>`;
		let fragmentPierced = false;

		// The fragment's response is of no use once the app shell fails, or the client goes away. Both reach the app
		// shell's body: a failure comes out of it, and the rewriter cancels it when its own output is cancelled.
		const appShellBody = appShellResponse.body && onSettled(appShellResponse.body, fragmentHost.discard);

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
			.on('web-fragment', {
				element(element) {
					if (element.getAttribute('fragment-id') !== fragmentId) return;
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

/**
 * Rewrites html so that any script tags and script preload/prefetch links become inert and don't execute.
 *
 * @param {Response} fragmentResponse response to rewrite
 * @returns {Response} rewritten response
 */
export function neutralizeScriptAndLinkTags(fragmentResponse: Response): Response {
	return new HTMLRewriter()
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
		})
		.transform(new Response(fragmentResponse.body, fragmentResponse));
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
 * @example
 * const wrappedBody = asReadableStream`<template>${response.body}</template>`;
 * const combinedStream = asReadableStream`${stream1}${stream2}`;
 */
export function asReadableStream(strings: TemplateStringsArray, ...values: Array<string | number | ReadableStream>) {
	return streamOf(strings, ...values).stream;
}

/**
 * Like asReadableStream, and also returns a function that discards the content: it cancels the interpolated streams,
 * and ends the result, even while the result is being read by someone else.
 */
function streamOf(strings: TemplateStringsArray, ...values: Array<string | number | ReadableStream>) {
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
					const result = await reader.read();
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
