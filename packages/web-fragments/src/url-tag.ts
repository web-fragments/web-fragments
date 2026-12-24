/**
 * Names the fragment that made a request in the request's url, for requests that can't carry the X-Web-Fragment-Id
 * header: `WebSocket`, `EventSource` and `navigator.sendBeacon()`.
 *
 * - `path`:  `/updates?room=1` -> `/__wf/_/ws/<fragmentId>/updates?room=1`
 * - `query`: `/updates?room=1` -> `/updates?room=1&__wf-fragment-id=<fragmentId>`
 *
 * reframed adds the tag and the gateway removes it, so neither the fragment's code nor its server see it. Both sides
 * use this module, so it must stay free of DOM and server APIs.
 *
 * The tag is a routing hint, not a security boundary: anyone can send a tagged request.
 */
export type UrlTagging = 'path' | 'query';

/** What a request with the tag in its path is for: a WebSocket handshake, or a plain HTTP request. */
export type TaggedRequestKind = 'ws' | 'http';

export interface UrlTag {
	fragmentId: string;
	tagging: UrlTagging;
	/** Set only for the `path` form. */
	kind?: TaggedRequestKind;
	/** The path and search that the fragment asked for, without the tag. */
	pathAndSearch: string;
}

/** The directory of the gateway's own urls, and of each fragment's urls (`/__wf/<fragmentId>/`). */
export const WF_DIRECTORY = '/__wf/';

/** `_` is reserved for the gateway, so it's never the id of a fragment. */
export const RESERVED_WF_DIRECTORY = `${WF_DIRECTORY}_/`;

const PATH_TAG = /^\/__wf\/_\/(ws|http)\/([^/]+)(\/.*)?$/;
const QUERY_PARAM = '__wf-fragment-id=';

export function isUrlTagging(value: unknown): value is UrlTagging {
	return value === 'path' || value === 'query';
}

/** Returns a copy of the url with the tag added. */
export function tagUrl(url: URL, fragmentId: string, tagging: UrlTagging, kind: TaggedRequestKind): URL {
	const tagged = new URL(url);
	const encodedId = encodeURIComponent(fragmentId);
	if (tagging === 'path') {
		tagged.pathname = `${RESERVED_WF_DIRECTORY}${kind}/${encodedId}${url.pathname}`;
	} else {
		// not with URLSearchParams, which would re-encode the fragment's own params
		tagged.search = `${url.search ? `${url.search}&` : '?'}${QUERY_PARAM}${encodedId}`;
	}
	return tagged;
}

/** Splits a tagged url into the tag and the url that the fragment asked for. Returns null if the url has no tag. */
export function parseUrlTag({ pathname, search }: { pathname: string; search: string }): UrlTag | null {
	const pathMatch = PATH_TAG.exec(pathname);
	if (pathMatch) {
		const fragmentId = decodeId(pathMatch[2]);
		if (fragmentId === null) return null;
		return {
			fragmentId,
			tagging: 'path',
			kind: pathMatch[1] as TaggedRequestKind,
			pathAndSearch: (pathMatch[3] ?? '/') + search,
		};
	}

	const params = search.slice(1).split('&');
	const index = params.findLastIndex((param) => param.startsWith(QUERY_PARAM));
	if (index < 0) return null;
	const fragmentId = decodeId(params[index].slice(QUERY_PARAM.length));
	if (fragmentId === null) return null;
	const ownSearch = params.toSpliced(index, 1).join('&');
	return { fragmentId, tagging: 'query', pathAndSearch: pathname + (ownSearch && `?${ownSearch}`) };
}

/** Returns the id in a path under `/__wf/<fragmentId>/`, or null if there is none. */
export function fragmentIdOfDirectory(pathname: string): string | null {
	return pathname.startsWith(WF_DIRECTORY) ? decodeId(pathname.slice(WF_DIRECTORY.length).split('/', 1)[0]) : null;
}

function decodeId(encodedId: string): string | null {
	try {
		return decodeURIComponent(encodedId);
	} catch {
		return null;
	}
}
