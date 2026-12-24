import { parseUrlTag, RESERVED_WF_DIRECTORY, tagUrl, WF_DIRECTORY, type UrlTag } from '../url-tag';
import type { FragmentConfig, FragmentGateway } from './fragment-gateway';

/**
 * Where to send a request that names its fragment in its url:
 *
 * - `fragment`: to this fragment, asking for `url`. `tag` is set if a tag was removed from the request's url.
 * - `unknown`: nowhere. It names no fragment that it could go to, so the gateway answers with a 404. Passing it to the
 *   app shell, which often answers every request with its html, would only hide the mistake.
 */
export type FragmentRoute =
	{ type: 'fragment'; fragment: FragmentConfig; url: URL; tag?: UrlTag } | { type: 'unknown' };

/**
 * Routes a WebSocket handshake by the fragment id in its url. Returns null if the url names no fragment.
 */
export function routeHandshake(gateway: FragmentGateway, url: URL): FragmentRoute | null {
	const tagRoute = routeTag(gateway, url, 'ws');
	if (tagRoute) return tagRoute;
	if (!url.pathname.startsWith(WF_DIRECTORY)) return null;

	// A handshake in a fragment's own directory, which the fragment addresses itself. The id in the path decides, and not
	// the route patterns, so that a handshake can't reach another fragment than the one it names.
	const fragment = gateway.getFragment(fragmentIdOfDirectory(url.pathname));
	return fragment ? { type: 'fragment', fragment, url } : { type: 'unknown' };
}

/**
 * Routes a plain HTTP request by the tag in its url. Returns null if the url has no tag.
 *
 * @param carriesTag whether this kind of request can be one that reframed tagged (`EventSource`, `sendBeacon()`)
 */
export function routeTaggedHttpRequest(gateway: FragmentGateway, url: URL, carriesTag: boolean): FragmentRoute | null {
	if (carriesTag) return routeTag(gateway, url, 'http');
	// A tag gives access to any path of the fragment's server. Don't let a link or an iframe open one as a page of the
	// host's origin. A tag in the query of such a request means nothing.
	return url.pathname.startsWith(RESERVED_WF_DIRECTORY) && parseUrlTag(url)?.tagging === 'path'
		? { type: 'unknown' }
		: null;
}

function routeTag(gateway: FragmentGateway, url: URL, kind: UrlTag['kind']): FragmentRoute | null {
	const tag = parseUrlTag(url);
	if (!tag) return null;
	const fragment = gateway.getFragment(tag.fragmentId);
	// only fragments that turned on urlTagging can be reached on every path
	if (!fragment?.urlTagging || (tag.kind && tag.kind !== kind)) return { type: 'unknown' };
	// `//host/path` is a url on another host when it's resolved against an origin, as endpoint functions often do
	if (tag.pathAndSearch.startsWith('//')) return { type: 'unknown' };
	return { type: 'fragment', fragment, url: withPathAndSearch(url, tag.pathAndSearch), tag };
}

function fragmentIdOfDirectory(pathname: string): string {
	try {
		return decodeURIComponent(pathname.slice(WF_DIRECTORY.length).split('/', 1)[0]);
	} catch {
		return '';
	}
}

/**
 * The origin that the fragment's WebSockets connect to directly, for a gateway in a Service Worker: handshakes never reach
 * a Service Worker, so the gateway can't connect them. Returns null for an endpoint function, whose server isn't known.
 */
export function directWebSocketOrigin({ endpoint, urlTagging }: FragmentConfig): string | null {
	return urlTagging && typeof endpoint !== 'function' ? new URL(endpoint).origin : null;
}

/** Returns a copy of the url with another path and search, on the same origin. */
export function withPathAndSearch(base: string | URL, pathAndSearch: string): URL {
	const url = new URL(base);
	const queryStart = pathAndSearch.indexOf('?');
	url.pathname = queryStart < 0 ? pathAndSearch : pathAndSearch.slice(0, queryStart);
	url.search = queryStart < 0 ? '' : pathAndSearch.slice(queryStart);
	url.hash = '';
	return url;
}

/**
 * Adds the request's tag to the target of a redirect, so that a browser that follows the redirect still reaches the
 * fragment. All browsers follow redirects of an EventSource, and WebKit follows those of a WebSocket handshake.
 *
 * Targets on another origin, and those that already name a fragment, stay as they are.
 *
 * @param location the `Location` header of the fragment's response
 * @param tag the tag of the request
 * @param requestUrl the url of the request, with or without the tag
 */
export function tagRedirect(location: string, tag: UrlTag, requestUrl: URL): string {
	let target: URL;
	try {
		target = new URL(location, withPathAndSearch(requestUrl, tag.pathAndSearch));
	} catch {
		return location;
	}
	if (target.host !== requestUrl.host || target.pathname.startsWith(WF_DIRECTORY) || parseUrlTag(target)) {
		return location;
	}
	const isAbsolute = URL.canParse(location);
	const tagged = tagUrl(target, tag.fragmentId, tag.tagging, tag.kind ?? 'http');
	return isAbsolute ? tagged.href : tagged.pathname + tagged.search + tagged.hash;
}
