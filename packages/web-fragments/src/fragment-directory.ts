/** The directory of Web Fragments' own urls, and of each fragment's urls (`/__wf/<fragmentId>/`). */
export const WF_DIRECTORY = '/__wf/';

/** The directory for Web Fragments' own urls. `_` is never the id of a fragment. */
export const RESERVED_WF_DIRECTORY = `${WF_DIRECTORY}_/`;

/** Whether a path is in a fragment's directory. Files directly in `/__wf/` are not, they're for Web Fragments itself. */
export function isInFragmentDirectory(pathname: string): boolean {
	return pathname.startsWith(WF_DIRECTORY) && pathname.includes('/', WF_DIRECTORY.length);
}

/** Returns the id in a path under `/__wf/<fragmentId>/`, or null if there is none. */
export function fragmentIdOfDirectory(pathname: string): string | null {
	if (!pathname.startsWith(WF_DIRECTORY)) return null;
	try {
		return decodeURIComponent(pathname.slice(WF_DIRECTORY.length).split('/', 1)[0]);
	} catch {
		return null;
	}
}
