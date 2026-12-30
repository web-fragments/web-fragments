/**
 * The kinds of requests the fragment gateway tells apart.
 *
 * - `navigation`: a hard navigation or reload of the page (`Sec-Fetch-Dest: document`)
 * - `fragment-page`: a page or file in a fragment's directory that's opened by itself, such as a link to a pdf. It has
 *   the same `Sec-Fetch-Dest` as a navigation, but no app shell to pierce into, so the gateway sets this type itself
 * - `iframe`: a request made by an `<iframe>` (`Sec-Fetch-Dest: iframe`), such as reframed's own iframe or an iframe
 *   of a fragment (see {@link isReframedIframeRequest} to tell them apart)
 * - `soft-navigation`: reframed fetching a fragment's html for a client-side navigation
 *   (`Sec-Fetch-Dest: empty` and `X-Fragment-Mode: embedded`)
 * - `data`: any other `fetch()` or `XMLHttpRequest` call (`Sec-Fetch-Dest: empty`)
 * - `asset`: everything else, such as scripts, styles, images and fonts, and requests that don't say what they are
 */
export type FragmentRequestType = 'navigation' | 'fragment-page' | 'iframe' | 'soft-navigation' | 'data' | 'asset';

/**
 * Identifies the type of a request that reached the gateway.
 *
 * Browsers describe a request in its `Sec-Fetch-Dest` header. A Service Worker doesn't see that header, so there the
 * request's `destination` property, which carries the same information, is used instead. Server runtimes report an
 * empty `destination` for every request, so they only go by the header: a request without it is an asset.
 *
 * @param request the incoming request
 * @returns the type of the request
 */
export function identifyRequestType(request: Request): FragmentRequestType {
	const secFetchDest =
		request.headers.get('sec-fetch-dest') ??
		(isServiceWorker() ? destinationToSecFetchDest(request.destination) : null);

	switch (secFetchDest) {
		case 'document':
			return 'navigation';
		case 'iframe':
			return 'iframe';
		case 'empty':
			return request.headers.get('x-fragment-mode') === 'embedded' ? 'soft-navigation' : 'data';
		default:
			return 'asset';
	}
}

/**
 * Maps `Request#destination` to the matching `Sec-Fetch-Dest` value. They're the same, except that an empty
 * destination (`fetch()`, `XMLHttpRequest`) is `empty` in the header.
 *
 * Returns null where there's nothing to map.
 */
function destinationToSecFetchDest(destination: RequestDestination | undefined): string | null {
	if (destination === undefined) return null;
	return destination === '' ? 'empty' : destination;
}

/**
 * Whether the gateway runs in a Service Worker.
 */
export function isServiceWorker(): boolean {
	const ServiceWorkerScope = (globalThis as { ServiceWorkerGlobalScope?: new () => unknown }).ServiceWorkerGlobalScope;
	// Cloudflare Workers' global is a ServiceWorkerGlobalScope too, but has no registration
	return ServiceWorkerScope !== undefined && globalThis instanceof ServiceWorkerScope && 'registration' in globalThis;
}

/**
 * The query parameter (`__wf=reframed`) that reframed adds to the url of its own hidden iframe.
 *
 * An iframe can't send custom request headers, so reframed marks the url instead. Only these requests get the reframed
 * stub document; any other iframe request is an iframe of the fragment and gets the fragment's page.
 *
 * Keep in sync with src/elements/reframed/utils/reframed-iframe-url.ts.
 */
export const REFRAMED_IFRAME_PARAM = '__wf';
export const REFRAMED_IFRAME_PARAM_VALUE = 'reframed';

const REFRAMED_IFRAME_MARKER = `${REFRAMED_IFRAME_PARAM}=${REFRAMED_IFRAME_PARAM_VALUE}`;

/**
 * Tells whether an iframe request comes from reframed's own hidden iframe, rather than from an iframe of the fragment.
 *
 * @param requestType the type of the request, see {@link identifyRequestType}
 * @param search the query of the request url, such as `?a=1&__wf=reframed`
 */
export function isReframedIframeRequest(requestType: FragmentRequestType, search: string): boolean {
	return requestType === 'iframe' && splitSearch(search).includes(REFRAMED_IFRAME_MARKER);
}

/**
 * Removes the reframed iframe marker from the query of a request url, leaving the rest of the query as it was.
 * Routes are matched against the query without the marker.
 *
 * @param search the query of the request url, such as `?a=1&__wf=reframed`
 * @returns the query without the marker, such as `?a=1`, or an empty string if nothing is left
 */
export function removeReframedIframeMarker(search: string): string {
	const params = splitSearch(search).filter((param) => param !== REFRAMED_IFRAME_MARKER);
	return params.length ? `?${params.join('&')}` : '';
}

function splitSearch(search: string): string[] {
	return search
		.replace(/^\?/, '')
		.split('&')
		.filter((param) => param !== '');
}
