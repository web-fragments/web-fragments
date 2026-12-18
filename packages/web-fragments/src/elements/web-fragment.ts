import { assert } from './reframed/utils/assert';
import { fragmentLoaded, type WebFragmentHost } from './web-fragment-host';

/**
 * How long a second bound `<web-fragment>` with the same `fragment-id` may wait for the first one before it's reported.
 *
 * Frameworks can keep the element they replace in the page while its exit animation runs (Vue and Svelte transitions,
 * Angular animations). Nothing tells such a replacement apart from a mistake except that the old element leaves, and
 * exit animations rarely take longer than a second.
 */
const DUPLICATE_GRACE_PERIOD_MS = 2000;

/**
 * Whether a `<web-fragment>` is bound: it shares the page's location, and is loaded from the page's URL.
 *
 * Keep in sync with the gateway's isBound().
 */
function isBound(element: Element): boolean {
	return !element.getAttribute('src');
}

/**
 * The web component that is used to render a web fragment.
 *
 * Like `<img>` and `<iframe>`, it dispatches a `load` event once the fragment has loaded, or an `error` event (an
 * `ErrorEvent` whose `error` property holds the reason) if it failed to load. Both are dispatched once, after the
 * element is connected, so listeners added right after inserting the element don't miss them. Neither bubbles.
 *
 * - `load` fires after the fragment's own `window` `load` event, once the fragment is displayed in this element.
 * - `error` fires if the fragment's html can't be fetched (network error or a non-200 response) or if its reframed
 *   context can't be initialized (for example because the gateway is missing a fragment registration for its url).
 *
 * A bound fragment shares the page's location, so it can be on a page only once. If another bound `<web-fragment>` in the
 * page already has the same `fragment-id`, the element stays empty until that one is removed, and then shows the fragment
 * and fires `load` as usual. If both are still in the page after two seconds, the waiting element also fires an `error`
 * event that reports the duplicate. Unbound fragments (with a `src`) can be on a page any number of times.
 */
export class WebFragment extends HTMLElement {
	/** The element that shows the bound fragment, for each fragment id. It can be on a page only once. */
	static #active = new Map<string, WebFragment>();
	/** The connected elements that wait for the active one to leave, for each fragment id, in connection order. */
	static #waiting = new Map<string, Set<WebFragment>>();

	#loadEventsObserved = false;
	#duplicateReported = false;
	#activeAs: string | undefined;
	#waitingAs: string | undefined;
	#duplicateTimer: ReturnType<typeof setTimeout> | undefined;

	async connectedCallback() {
		const fragmentId = this.getAttribute('fragment-id');

		if (!fragmentId) {
			throw new Error('The <web-fragment> is missing fragment-id attribute!');
		}

		if (!isBound(this)) {
			// An unbound fragment has a location of its own, so it doesn't get in the way of other copies.
			this.#load(fragmentId);
			return;
		}

		const active = WebFragment.#active.get(fragmentId);
		if (active !== this && (active?.isConnected || WebFragment.#waiting.has(fragmentId))) {
			this.#wait(fragmentId);
		} else {
			this.#show(fragmentId);
		}
	}

	disconnectedCallback() {
		this.#stopWaiting();

		const fragmentId = this.#activeAs;
		if (fragmentId === undefined) return;
		this.#activeAs = undefined;

		// This callback also runs when the element is moved, and an app may remove several elements one by one. Hand over
		// once the app's task is done, and only if this element really left. By then its iframe is gone too.
		queueMicrotask(() => {
			if (WebFragment.#active.get(fragmentId) !== this) return;
			if (this.#activeAs === fragmentId) return;
			WebFragment.#active.delete(fragmentId);

			const [next] = WebFragment.#waiting.get(fragmentId) ?? [];
			if (next) {
				next.#stopWaiting();
				next.#show(fragmentId);
			}
		});
	}

	/** Waits for the element that shows the fragment to leave, and reports a duplicate if it stays. */
	#wait(fragmentId: string) {
		const waiting = WebFragment.#waiting.get(fragmentId) ?? new Set();
		WebFragment.#waiting.set(fragmentId, waiting.add(this));
		this.#waitingAs = fragmentId;

		if (!this.#duplicateReported) {
			this.#duplicateTimer = setTimeout(() => this.#reportDuplicate(fragmentId), DUPLICATE_GRACE_PERIOD_MS);
		}
	}

	#stopWaiting() {
		clearTimeout(this.#duplicateTimer);
		if (this.#waitingAs === undefined) return;

		const waiting = WebFragment.#waiting.get(this.#waitingAs);
		waiting?.delete(this);
		if (waiting?.size === 0) WebFragment.#waiting.delete(this.#waitingAs);
		this.#waitingAs = undefined;
	}

	#show(fragmentId: string) {
		WebFragment.#active.set(fragmentId, this);
		this.#activeAs = fragmentId;
		this.#load(fragmentId);
	}

	#load(fragmentId: string) {
		const fragmentSrc = this.getAttribute('src');
		let settledFragmentHost = null;

		if (this.shadowRoot?.querySelector('[data-wf-duplicate]')) {
			// In development mode the gateway renders its duplicate error into the extra elements. This one isn't a
			// duplicate anymore, so it starts over as an element that wasn't pierced.
			this.shadowRoot.replaceChildren();
		} else if (this.shadowRoot) {
			assert(this.shadowRoot.firstElementChild !== null, `<web-fragment> contains a shadowroot but no children!`);
			assert(
				this.shadowRoot.firstElementChild.getAttribute('fragment-id') === fragmentId,
				`<web-fragment> contains a <web-fragment-host> with mismatched fragment-id!`,
			);
			settledFragmentHost = this.shadowRoot.firstElementChild;
		} else {
			this.attachShadow({ mode: 'open' });
		}

		// Since fragments will most likely contain other block elements, they should be blocks themselves by default
		// If the host's initial html was pierced, the html already contains the following sheet.
		// However it is possible for piercing to be disabled or the web-fragment could be dynamically created and for these scenarios we create the sheet here again, even at risk of slight duplication.
		const blockSheet = new CSSStyleSheet();
		blockSheet.insertRule(':host { display: block; }');
		this.shadowRoot?.adoptedStyleSheets.push(blockSheet);

		if (settledFragmentHost) {
			// The gateway pierced the fragment straight into this element, or this element was moved within the document.
			this.#dispatchLoadEvents(settledFragmentHost as WebFragmentHost, Promise.resolve());
			return;
		}

		const piercedWebFragmentHost = document.querySelector(
			`web-fragment-host[fragment-id="${fragmentId}"]`,
		) as WebFragmentHost;
		if (piercedWebFragmentHost) {
			const portaled = piercedWebFragmentHost.portalHost(this.shadowRoot!);
			this.#dispatchLoadEvents(piercedWebFragmentHost, portaled);
		} else {
			// There is no <web-fragment-host> element in the document that could be adopted into this <web-fragment>.
			// Instantiate a new <web-fragment-host> element to fetch the fragment
			const fragmentHost = document.createElement('web-fragment-host');
			fragmentHost.setAttribute('fragment-id', fragmentId);
			if (fragmentSrc) {
				fragmentHost.setAttribute('src', fragmentSrc);
			}
			this.shadowRoot?.appendChild(fragmentHost);
			this.#dispatchLoadEvents(fragmentHost as WebFragmentHost, Promise.resolve());
		}
	}

	/**
	 * Reports that another <web-fragment> in the page already shows this bound fragment. Both would show the same thing,
	 * because a bound fragment is loaded from the page's URL, and both would control the page's location.
	 *
	 * This doesn't count as the element's `load` or `error` event: the element still fires one if it shows the fragment
	 * later on.
	 */
	#reportDuplicate(fragmentId: string) {
		const error = new Error(
			`Web Fragments: this page contains more than one bound <web-fragment fragment-id="${fragmentId}">. ` +
				"A bound fragment shares the page's location, so only the first element shows it. " +
				'This element will show the fragment once the first one is removed. ' +
				'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
				'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once',
		);
		this.#duplicateReported = true;
		console.error(error.message);
		this.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
	}

	async #dispatchLoadEvents(fragmentHost: WebFragmentHost, portaled: Promise<void>) {
		// Dispatch the events only once, even if this element is moved within the document.
		if (this.#loadEventsObserved) return;
		this.#loadEventsObserved = true;

		// <web-fragment> is defined before <web-fragment-host>, so the host might not be upgraded yet.
		await customElements.whenDefined('web-fragment-host');

		fragmentHost[fragmentLoaded].then(
			// A pierced fragment can finish loading before it's portaled into this element, so wait for that too.
			() => portaled.then(() => this.dispatchEvent(new Event('load'))),
			(error) => this.dispatchEvent(new ErrorEvent('error', { error, message: error?.message })),
		);
	}
}
