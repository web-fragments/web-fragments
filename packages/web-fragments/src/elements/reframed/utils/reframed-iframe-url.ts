/**
 * The query parameter that marks the request of reframed's own hidden iframe.
 *
 * An iframe can't send custom request headers, so reframed marks the url of its iframe instead. The gateway serves the
 * reframed stub document only to requests that carry this marker, and proxies every other iframe request to the
 * fragment endpoint like any other page. reframed removes the marker from the iframe's location before any fragment
 * script runs.
 *
 * Keep in sync with REFRAMED_IFRAME_PARAM in src/gateway/request-type.ts.
 */
export const REFRAMED_IFRAME_PARAM = '__wf';
export const REFRAMED_IFRAME_PARAM_VALUE = 'reframed';

const MARKER = `${REFRAMED_IFRAME_PARAM}=${REFRAMED_IFRAME_PARAM_VALUE}`;

/**
 * Returns the url with the reframed iframe marker appended to its query.
 *
 * The rest of the query isn't touched (URLSearchParams would re-encode it), so that removing the marker restores the
 * original url exactly.
 */
export function addReframedIframeMarker(url: string | URL): string {
	const markedUrl = new URL(url, location.href);
	if (!hasReframedIframeMarker(markedUrl)) {
		markedUrl.search = markedUrl.search.length > 1 ? `${markedUrl.search}&${MARKER}` : `?${MARKER}`;
	}
	return markedUrl.href;
}

/**
 * Returns true if the url carries the reframed iframe marker.
 */
export function hasReframedIframeMarker(url: string | URL): boolean {
	return new URL(url, location.href).search.replace(/^\?/, '').split('&').includes(MARKER);
}

/**
 * Returns the url without the reframed iframe marker.
 *
 * Only the marker is removed, so the rest of the url, including the order and encoding of other query parameters,
 * stays as it was.
 */
export function removeReframedIframeMarker(url: string | URL): string {
	const unmarkedUrl = new URL(url, location.href);
	unmarkedUrl.search = removeMarkerFromSearch(unmarkedUrl.search);
	return unmarkedUrl.href;
}

function removeMarkerFromSearch(search: string): string {
	const params = search
		.replace(/^\?/, '')
		.split('&')
		.filter((param) => param !== '' && param !== MARKER);
	return params.length ? `?${params.join('&')}` : '';
}
