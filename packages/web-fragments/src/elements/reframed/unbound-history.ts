/**
 * The session history of an unbound fragment.
 *
 * An unbound fragment has a history of its own, and doesn't add entries to the history of the page. So reframed keeps
 * the entries itself. They outlive the fragment's document: when the fragment reloads or navigates to another page, the
 * new document continues with the same history, like in an iframe.
 */
export type UnboundHistory = {
	entries: UnboundHistoryEntry[];
	/** The index of the current entry. */
	cursor: number;
};

type UnboundHistoryEntry = {
	/** A copy that belongs to the main window, so that it doesn't keep the window of an old document in memory. */
	state: unknown;
	/** The state of the Navigation API, which is separate from `history.state`. Also a copy for the main window. */
	navigationState: unknown;
	url: string;
	/** Identifies the document of the entry. Going to an entry of another document loads the entry's page. */
	document: object;
};

/**
 * Everything that the next document of an unbound fragment takes over from the previous one.
 */
export type UnboundNavigation = {
	url: string;
	history: UnboundHistory;
	/** The `x-web-fragment-id` response header of the previous page. */
	servedBy: string | null;
};

export type UnboundNavigationType = 'push' | 'replace' | 'reload';

export function createUnboundHistory(url: string): UnboundHistory {
	return { entries: [{ state: null, navigationState: undefined, url, document: {} }], cursor: 0 };
}

/**
 * Updates the history for a navigation to a new document.
 *
 * @param type how the navigation was started, or undefined in browsers without the Navigation API, which don't tell
 * @param navigationState the state that the browser gave the new document. Only Firefox passes on the `state` of
 *   `navigation.navigate()`, also on a plain page.
 */
export function recordNavigation(
	history: UnboundHistory,
	url: string,
	type?: UnboundNavigationType,
	navigationState?: unknown,
) {
	const current = history.entries[history.cursor];
	type ??= url === current.url ? 'reload' : 'push';

	// a reloaded document keeps its entries and their state
	if (type === 'reload') return;

	if (type === 'push') history.cursor++;
	history.entries.splice(history.cursor, type === 'push' ? Infinity : 1, {
		state: null,
		navigationState: structuredClone(navigationState),
		url,
		document: {},
	});
}

/**
 * Returns a function that copies the Navigation API state of the fragment's current entry to the history. Call it before
 * the fragment leaves the entry.
 */
export function createNavigationStateSaver(iframeWindow: Window, history: UnboundHistory): () => void {
	const { navigation, NavigationHistoryEntry } = iframeWindow as Window & Partial<typeof globalThis>;
	if (!navigation || !NavigationHistoryEntry) return () => {};

	// the fragment can patch this method
	const { getState } = NavigationHistoryEntry.prototype;
	return () => {
		if (!navigation.currentEntry) return;
		history.entries[history.cursor].navigationState = structuredClone(getState.call(navigation.currentEntry));
	};
}
