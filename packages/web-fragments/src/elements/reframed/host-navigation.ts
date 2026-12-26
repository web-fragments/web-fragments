/**
 * Tells bound fragments about same-document navigations in the host realm.
 *
 * All frames of a page share one joint session history, so a bound fragment uses the host realm's history instead of
 * adding entries of its own (see the history patches in iframe-patches.ts). It also has to follow the navigations that
 * other code starts:
 *
 * - traversals (back and forward) and hash navigations fire a popstate event
 * - history.pushState() and replaceState() don't fire popstate, but the Navigation API's currententrychange event
 *   reports them, along with same-document navigations that are started or intercepted through the Navigation API
 */

const historyPatchedSymbol = Symbol('reframed:historyPatched');

/**
 * While a bound fragment calls one of the host realm's history methods: the id of the entry that was current before the
 * call, or null if the browser has no Navigation API. Undefined at all other times.
 */
let entryBeforeFragmentCall: string | null | undefined;

/**
 * Runs a bound fragment's call to one of the host realm's history methods.
 *
 * currententrychange fires synchronously within the call and would also reach the fragment that made it, but just like
 * in a page of its own, a fragment gets no popstate for its own pushState(). The fragment's patched history method tells the
 * host realm and the other fragments about the call instead.
 *
 * Only the fragment's own navigation is skipped: if host realm code navigates again from a currententrychange listener
 * during the call, such as to redirect, the fragments still learn about that navigation.
 */
export function callHistoryFromFragment<T>(callHistory: () => T): T {
	const navigation = window.navigation as Navigation | undefined;
	const previousEntry = entryBeforeFragmentCall;
	entryBeforeFragmentCall = navigation?.currentEntry?.id ?? null;
	try {
		return callHistory();
	} finally {
		entryBeforeFragmentCall = previousEntry;
	}
}

/**
 * Calls the listener once for each same-document navigation in the host realm, after location and history.state changed.
 */
export function onHostNavigation(listener: (event: Event) => void, signal: AbortSignal) {
	// TypeScript's DOM lib declares window.navigation as always present, but the browsers below don't have it.
	const navigation = window.navigation as Navigation | undefined;

	if (!navigation) {
		patchHistoryMethods();
		window.addEventListener('reframed:navigate', listener, { signal });
		window.addEventListener('popstate', listener, { signal });
		return;
	}

	// A hash navigation fires both currententrychange and popstate. This is the id of the entry that
	// currententrychange reported last, so that the popstate for the same entry isn't reported again.
	let reportedEntryId: string | undefined;

	navigation.addEventListener(
		'currententrychange',
		(event) => {
			// popstate reports traversals. The type is null for navigation.updateCurrentEntry(), which doesn't navigate.
			if (event.navigationType !== 'push' && event.navigationType !== 'replace') return;

			reportedEntryId = navigation.currentEntry?.id;

			// The fragment's own push or replace is the one that leaves the entry that was current before its call.
			const isFragmentsOwnNavigation =
				entryBeforeFragmentCall !== undefined && event.from.id === entryBeforeFragmentCall;
			if (!isFragmentsOwnNavigation) {
				listener(event);
			}
		},
		{ signal },
	);

	window.addEventListener(
		'popstate',
		(event) => {
			// Untrusted popstate events come from a fragment's patched history methods, or from host realm code that dispatches them.
			if (event.isTrusted) {
				const alreadyReported = reportedEntryId !== undefined && reportedEntryId === navigation.currentEntry?.id;
				reportedEntryId = undefined;
				if (alreadyReported) return;
			}
			listener(event);
		},
		{ signal },
	);
}

/**
 * Fallback for browsers without the Navigation API: Safari before 26.2 (which on iOS is tied to the version of the
 * operating system, so older iPhones and iPads can't update it) and Firefox before 147, such as Firefox 115 ESR.
 * Delete it, and the branch that uses it, once those browsers don't need to be supported anymore.
 *
 * We looked at Navigation API polyfills (in December 2026) and found them unsuitable. These browsers have no event for
 * pushState() and replaceState(), so a polyfill has to patch the same methods, and the ones we found also change the app
 * shell's history.state. The commit that added this fallback has the details.
 */
function patchHistoryMethods() {
	if (historyPatchedSymbol in window) return;
	Object.assign(window, { [historyPatchedSymbol]: true });

	for (const historyMethod of ['pushState', 'replaceState'] as const) {
		const originalFn = window.history[historyMethod];

		// A writable data property, like the native method, so that host realm code that wraps these methods by
		// assigning to them (routers such as Qwik Router, analytics and session replay tools) works as it does without
		// Web Fragments: what it assigns is what later reads return, and when its wrapper calls the function it
		// replaced, the call reaches this one and the bound fragments still learn about the navigation.
		Object.defineProperty(window.history, historyMethod, {
			value: function reframedHistoryMethod(...args: Parameters<History['pushState']>) {
				Reflect.apply(originalFn, window.history, args);
				window.dispatchEvent(new CustomEvent('reframed:navigate'));
			},
			writable: true,
			configurable: true,
		});
	}
}
