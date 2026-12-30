import { assert } from './reframed/utils/assert';
import {
	fragmentLoaded,
	fragmentNavigation,
	fragmentNavigationObserver,
	type WebFragmentHost,
} from './web-fragment-host';
import type { UnboundNavigation } from './reframed/unbound-history';
import { isBoundFragment } from '../is-bound-fragment';

/**
 * The web component that is used to render a web fragment.
 *
 * Like `<img>` and `<iframe>`, it dispatches a `load` event once the fragment has loaded, or an `error` event (an
 * `ErrorEvent` whose `error` property holds the reason) if it failed to load. One of them is dispatched after the
 * element is connected, so listeners added right after inserting the element don't miss it. Neither bubbles.
 *
 * - `load` fires after the fragment's own `window` `load` event, once the fragment is displayed in this element.
 * - `error` fires if the fragment's html can't be fetched (network error or a non-200 response) or if its reframed
 *   context can't be initialized (for example because the gateway is missing a fragment registration for its url).
 *
 * An unbound fragment (with a `src`) that reloads or navigates to another document loads the new page in place, like an
 * `<iframe>`. The element then dispatches `load` or `error` again, and its `src` attribute stays the same.
 *
 * A bound fragment shares the page's location, so it can be on a page only once. An element whose `fragment-id` is
 * taken by another bound `<web-fragment>` fails to load: it logs the error, fires `error`, and never loads afterwards.
 * Unbound fragments (with a `src`) can be on a page any number of times.
 *
 * Like `<iframe src>`, `fragment-id` can be set after the element is inserted, as frameworks do with bound attributes:
 * the element waits for it. Changing `fragment-id` once the fragment has initialized is ignored, with a warning.
 */
export class WebFragment extends HTMLElement {
	/** The element that shows the bound fragment, for each fragment id. It can be on a page only once. */
	static #active = new Map<string, WebFragment>();
	static observedAttributes = ['fragment-id'];

	/** The <web-fragment-host> whose outcome this element reports with its load and error events. */
	#observedHost: WebFragmentHost | undefined;
	/** Identifies the load that is reported next. The outcome of an earlier load is ignored. */
	#currentLoad: object | undefined;
	/** Set once this element failed as a duplicate. Like any element that failed to load, it never loads afterwards. */
	#failed = false;
	#activeAs: string | undefined;
	#duplicateCheck: ReturnType<typeof setTimeout> | undefined;
	/** The fragment-id this element initialized with */
	#fragmentId: string | null = null;

	attributeChangedCallback(_name: string, _oldValue: string | null, newValue: string | null) {
		if (this.#fragmentId) {
			if (newValue !== this.#fragmentId) {
				console.warn(
					`<web-fragment> ignores the change of its fragment-id from "${this.#fragmentId}" to "${newValue}": ` +
						'the fragment-id can only be set once. Insert a new <web-fragment> to show another fragment.',
				);
			}
			return;
		}

		// Initialize in a microtask, so that a src set right after fragment-id, as frameworks set one attribute after
		// another, is applied too. An element with fragment-id at insertion initializes in connectedCallback() first.
		if (this.isConnected && newValue) {
			queueMicrotask(() => {
				if (this.isConnected && !this.#fragmentId) void this.connectedCallback();
			});
		}
	}

	async connectedCallback() {
		// a moved element keeps the fragment-id it initialized with
		const fragmentId = this.#fragmentId ?? this.getAttribute('fragment-id');

		// wait for fragment-id, see attributeChangedCallback()
		if (!fragmentId) return;
		this.#fragmentId = fragmentId;

		if (this.#failed) return;

		if (!isBoundFragment(this)) {
			// An unbound fragment has a location of its own, so it doesn't get in the way of other copies.
			this.#load(fragmentId);
			return;
		}

		if (this.#isTaken(fragmentId)) {
			// An app that replaces an element may insert the new one before it removes the old one. Decide once its task
			// is done, after the old element handed over.
			this.#duplicateCheck = setTimeout(() => {
				this.#duplicateCheck = undefined;
				if (this.#isTaken(fragmentId)) this.#fail(fragmentId);
				else this.#show(fragmentId);
			});
		} else {
			this.#show(fragmentId);
		}
	}

	disconnectedCallback() {
		clearTimeout(this.#duplicateCheck);
		this.#duplicateCheck = undefined;

		const fragmentId = this.#activeAs;
		if (fragmentId === undefined) return;
		this.#activeAs = undefined;

		// This callback also runs when the element is moved within the document. Free the id only if the element really
		// left, once the app's current task is done. By then its iframe is gone too.
		queueMicrotask(() => {
			if (WebFragment.#active.get(fragmentId) !== this) return;
			if (this.#activeAs === fragmentId) return;
			WebFragment.#active.delete(fragmentId);
		});
	}

	/** Whether another connected element shows the bound fragment. */
	#isTaken(fragmentId: string): boolean {
		const active = WebFragment.#active.get(fragmentId);
		return active !== undefined && active !== this && active.isConnected;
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
			void this.#dispatchLoadEvents(settledFragmentHost as WebFragmentHost, Promise.resolve());
			return;
		}

		const piercedWebFragmentHost = document.querySelector(
			`web-fragment-host[fragment-id="${fragmentId}"]`,
		) as WebFragmentHost;
		if (piercedWebFragmentHost) {
			const portaled = piercedWebFragmentHost.portalHost(this.shadowRoot!);
			void this.#dispatchLoadEvents(piercedWebFragmentHost, portaled);
		} else {
			// There is no <web-fragment-host> element in the document that could be adopted into this <web-fragment>.
			// Instantiate a new <web-fragment-host> element to fetch the fragment
			const fragmentHost = document.createElement('web-fragment-host');
			fragmentHost.setAttribute('fragment-id', fragmentId);
			if (fragmentSrc) {
				fragmentHost.setAttribute('src', fragmentSrc);
			}
			this.shadowRoot?.appendChild(fragmentHost);
			void this.#dispatchLoadEvents(fragmentHost as WebFragmentHost, Promise.resolve());
		}
	}

	/**
	 * Fails because another <web-fragment> in the page shows this bound fragment. Both would show the same thing,
	 * because a bound fragment is loaded from the page's URL, and both would control the page's location.
	 *
	 */
	#fail(fragmentId: string) {
		this.#failed = true;
		const error = new Error(
			`Web Fragments: this page contains more than one bound <web-fragment fragment-id="${fragmentId}">. ` +
				"A bound fragment shares the page's location, so only the first element shows it. " +
				'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
				'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once',
		);
		console.error(error.message);
		this.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
	}

	async #dispatchLoadEvents(fragmentHost: WebFragmentHost, portaled: Promise<void>) {
		// Dispatch the events only once for each load, even if this element is moved within the document.
		if (this.#observedHost === fragmentHost) return;
		this.#observedHost = fragmentHost;
		const load = (this.#currentLoad = {});

		// <web-fragment> is defined before <web-fragment-host>, so the host might not be upgraded yet.
		await customElements.whenDefined('web-fragment-host');

		fragmentHost[fragmentNavigationObserver] = {
			navigated: (navigation) => this.#navigate(fragmentHost, navigation),
			failed: (error) => {
				this.#currentLoad = undefined;
				this.#dispatchError(error);
			},
		};

		fragmentHost[fragmentLoaded].then(
			// A pierced fragment can finish loading before it's portaled into this element, so wait for that too.
			async () => {
				await portaled;
				if (this.#currentLoad === load) this.dispatchEvent(new Event('load'));
			},
			(error) => {
				if (this.#currentLoad === load) this.#dispatchError(error);
			},
		);
	}

	#dispatchError(error: Error) {
		this.dispatchEvent(new ErrorEvent('error', { error, message: error?.message }));
	}

	/**
	 * Loads the page that an unbound fragment navigated to. The fragment gets a new <web-fragment-host>, and with it a new
	 * JavaScript context. Removing the old one cleans up everything that belongs to the old page.
	 */
	#navigate(previousHost: WebFragmentHost, navigation: UnboundNavigation) {
		if (!previousHost.isConnected) return;

		const fragmentHost = document.createElement('web-fragment-host') as WebFragmentHost;
		fragmentHost.setAttribute('fragment-id', this.#fragmentId!);
		fragmentHost.setAttribute('src', navigation.url);
		fragmentHost[fragmentNavigation] = navigation;
		previousHost.replaceWith(fragmentHost);
		void this.#dispatchLoadEvents(fragmentHost, Promise.resolve());
	}
}
