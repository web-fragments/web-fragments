import { RESERVED_WF_DIRECTORY } from './fragment-directory';

/**
 * Names the fragment that made a request in the request's url, for requests that can't carry the X-Web-Fragment-Id
 * header: `WebSocket`, `EventSource` and `navigator.sendBeacon()`.
 *
 * - `path`:  `/updates?room=1` -> `/__wf/_/request/<fragmentId>/updates?room=1`
 * - `query`: `/updates?room=1` -> `/updates?room=1&__wf-fragment-id=<fragmentId>`
 *
 * reframed adds the tag and the gateway removes it, so neither the fragment's code nor its server see it. Both sides
 * use this module, so it must stay free of DOM and server APIs.
 *
 * The tag is a routing hint, not a security boundary: anyone can send a tagged request.
 */
export type RequestTagging = 'path' | 'query';

export interface RequestTag {
	fragmentId: string;
	tagging: RequestTagging;
	/** The path and search that the fragment asked for, without the tag. */
	pathAndSearch: string;
}

const PATH_TAG_DIRECTORY = `${RESERVED_WF_DIRECTORY}request/`;
const QUERY_PARAM = '__wf-fragment-id=';

export function isRequestTagging(value: unknown): value is RequestTagging {
	return value === 'path' || value === 'query';
}

/** Returns a copy of the url with the tag added. */
export function tagUrl(url: URL, fragmentId: string, tagging: RequestTagging): URL {
	const tagged = new URL(url);
	const encodedId = encodeURIComponent(fragmentId);
	if (tagging === 'path') {
		tagged.pathname = `${PATH_TAG_DIRECTORY}${encodedId}${url.pathname}`;
	} else {
		// not with URLSearchParams, which would re-encode the fragment's own params
		tagged.search = `${url.search ? `${url.search}&` : '?'}${QUERY_PARAM}${encodedId}`;
	}
	return tagged;
}

/** Splits a tagged url into the tag and the url that the fragment asked for. Returns null if the url has no tag. */
export function parseRequestTag({ pathname, search }: { pathname: string; search: string }): RequestTag | null {
	if (pathname.startsWith(PATH_TAG_DIRECTORY)) {
		const [encodedId] = pathname.slice(PATH_TAG_DIRECTORY.length).split('/', 1);
		const fragmentId = decodeId(encodedId);
		if (!fragmentId) return null;
		const ownPathname = pathname.slice(PATH_TAG_DIRECTORY.length + encodedId.length) || '/';
		return { fragmentId, tagging: 'path', pathAndSearch: ownPathname + search };
	}

	const params = search.slice(1).split('&');
	const index = params.findLastIndex((param) => param.startsWith(QUERY_PARAM));
	if (index < 0) return null;
	const fragmentId = decodeId(params[index].slice(QUERY_PARAM.length));
	if (fragmentId === null) return null;
	const ownSearch = params.toSpliced(index, 1).join('&');
	return { fragmentId, tagging: 'query', pathAndSearch: pathname + (ownSearch && `?${ownSearch}`) };
}

function decodeId(encodedId: string): string | null {
	try {
		return decodeURIComponent(encodedId);
	} catch {
		return null;
	}
}
