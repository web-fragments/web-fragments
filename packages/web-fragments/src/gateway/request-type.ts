/**
 * The kinds of requests the fragment gateway tells apart.
 *
 * - `navigation`: a hard navigation or reload of the page (`Sec-Fetch-Dest: document`)
 * - `iframe`: a request made by an `<iframe>` (`Sec-Fetch-Dest: iframe`), such as reframed's own iframe
 * - `soft-navigation`: reframed fetching a fragment's html for a client-side navigation
 *   (`Sec-Fetch-Dest: empty` and `X-Fragment-Mode: embedded`)
 * - `data`: any other `fetch()` or `XMLHttpRequest` call (`Sec-Fetch-Dest: empty`)
 * - `asset`: everything else, such as scripts, styles, images and fonts, and requests that don't say what they are
 */
export type FragmentRequestType = 'navigation' | 'iframe' | 'soft-navigation' | 'data' | 'asset';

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
