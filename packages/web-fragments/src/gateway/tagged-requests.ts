import { fragmentIdOfDirectory, isInFragmentDirectory, WF_DIRECTORY } from '../fragment-directory';
import { parseRequestTag, tagUrl, type RequestTag } from '../request-tag';
import type { FragmentConfig, FragmentGateway } from './fragment-gateway';

/**
 * Where to send a request that names its fragment in its url:
 *
 * - `fragment`: to this fragment, asking for `url`. `tag` is set if a tag was removed from the request's url.
 * - `unknown`: nowhere. It names no fragment that it could go to, so the gateway answers with a 404. Passing it to the
 *   app shell, which often answers every request with its html, would only hide the mistake. `fragmentId` is set if that's
 *   because no fragment has this id.
 */
export type FragmentRoute =
	| { type: 'fragment'; fragment: FragmentConfig; url: URL; tag?: RequestTag }
	| { type: 'unknown'; fragmentId: string | null };

/**
 * Routes a request by the tag in its url. Returns null if the url has no tag.
 *
 * @param carriesTag whether this kind of request can be one that reframed tagged (`WebSocket`, `EventSource`,
 *   `sendBeacon()`)
 */
export function routeTaggedRequest(gateway: FragmentGateway, url: URL, carriesTag: boolean): FragmentRoute | null {
	const tag = parseRequestTag(url);
	if (!tag) return null;
	// A tag gives access to any path of the fragment's server. Don't let a link or an iframe open one as a page of the
	// host's origin. A tag in the query of such a request means nothing.
	if (!carriesTag) return tag.tagging === 'path' ? { type: 'unknown', fragmentId: null } : null;

	const fragment = gateway.getFragment(tag.fragmentId);
	if (!fragment) return { type: 'unknown', fragmentId: tag.fragmentId };
	// `//host/path` is a url on another host when it's resolved against an origin, as endpoint functions often do
	if (tag.pathAndSearch.startsWith('//')) return { type: 'unknown', fragmentId: null };
	return { type: 'fragment', fragment, url: withPathAndSearch(url, tag.pathAndSearch), tag };
}

/**
 * Routes a WebSocket handshake by the fragment id in its url: in a tag, or in the path of a fragment's own directory.
 * Returns null if the url names no fragment.
 */
export function routeHandshake(gateway: FragmentGateway, url: URL): FragmentRoute | null {
	const tagRoute = routeTaggedRequest(gateway, url, true);
	if (tagRoute || !isInFragmentDirectory(url.pathname)) return tagRoute;
	const fragmentId = fragmentIdOfDirectory(url.pathname);
	const fragment = gateway.getFragment(fragmentId ?? '');
	return fragment ? { type: 'fragment', fragment, url } : { type: 'unknown', fragmentId };
}

/**
 * The origin that the fragment's WebSockets and beacons go to directly, for a gateway in a Service Worker. Handshakes never
 * reach a Service Worker, and neither do beacons that Firefox sends while the user leaves the page.
 *
 * Returns null if the gateway doesn't know the fragment's server: the endpoint isn't a url, or it's a function that answers
 * requests itself or changes their path or query.
 *
 * @param serverOrigin where the gateway sent the request for the fragment's html, if an endpoint function decided that
 */
export function getDirectEndpoint({ endpoint }: FragmentConfig, serverOrigin: string | undefined): string | null {
	if (typeof endpoint === 'function') return serverOrigin ?? null;
	return URL.canParse(endpoint) ? new URL(endpoint).origin : null;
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
 * @param forwardedHost the request's `X-Forwarded-Host` header: the host that the browser sees, if a proxy in front of the
 * gateway changes `Host`
 */
export function tagRedirect(
	location: string,
	tag: RequestTag,
	requestUrl: URL,
	forwardedHost: string | null | undefined,
): string {
	let target: URL;
	try {
		target = new URL(location, withPathAndSearch(requestUrl, tag.pathAndSearch));
	} catch {
		return location;
	}
	// each proxy can add its own host to the header, the browser's one is the first
	const publicHost = forwardedHost?.split(',', 1)[0].trim().toLowerCase();
	const isSameHost = target.host === requestUrl.host || target.host === publicHost;
	if (!isSameHost || target.pathname.startsWith(WF_DIRECTORY) || parseRequestTag(target)) {
		return location;
	}
	const isAbsolute = URL.canParse(location);
	const tagged = tagUrl(target, tag.fragmentId, tag.tagging);
	return isAbsolute ? tagged.href : tagged.pathname + tagged.search + tagged.hash;
}
