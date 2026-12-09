import { assert } from './reframed/utils/assert';
import { fragmentLoaded, type WebFragmentHost } from './web-fragment-host';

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
 */
export class WebFragment extends HTMLElement {
	#loadEventsObserved = false;

	async connectedCallback() {
		const fragmentId = this.getAttribute('fragment-id');
		const fragmentSrc = this.getAttribute('src');
		let settledFragmentHost = null;

		if (!fragmentId) {
			throw new Error('The <web-fragment> is missing fragment-id attribute!');
		}

		if (this.shadowRoot) {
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
