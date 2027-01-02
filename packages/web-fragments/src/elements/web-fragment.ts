import { assert } from './reframed/utils/assert';
import { fragmentLoaded, type WebFragmentHost } from './web-fragment-host';
import { isBoundFragment } from '../is-bound-fragment';
import { isPageArriving, isPiercedIntoPage, waitWhile } from './pierced-page';

/** The element's own styles. One sheet for all elements, created when the first one loads its fragment. */
let hostStyleSheet: CSSStyleSheet | undefined;

/**
 * The web component that is used to render a web fragment.
 *
 * Like `<img>` and `<iframe>`, it dispatches a `load` event once the fragment has loaded, or an `error` event (an
 * `ErrorEvent` whose `error` property holds the reason) if it failed to load. One of them is dispatched for each time
 * that the element loads its fragment, after the element is connected, so listeners added right after inserting the
 * element don't miss them. Neither bubbles.
 *
 * - `load` fires after the fragment's own `window` `load` event, once the fragment is displayed in this element.
 * - `error` fires if the fragment's html can't be fetched (network error or a non-200 response) or if its reframed
 *   context can't be initialized (for example because the gateway is missing a fragment registration for its url).
 *
 * A bound fragment shares the page's location, so it can be on a page only once. An element whose `fragment-id` is
 * taken by another bound `<web-fragment>` fails to load: it logs the error, fires `error`, shows nothing, and never
 * loads afterwards. Unbound fragments (with a `src`) can be on a page any number of times.
 *
 * Like `<iframe src>`, `fragment-id` can be set after the element is inserted, as frameworks do with bound attributes:
 * the element waits for it. Changing `fragment-id` once the fragment has initialized is ignored, with a warning.
 *
 * The fragment lives as long as the element is in the document. Removing the element destroys the fragment, as removing
 * an `<iframe>` destroys its document: the element is empty then, and if it's inserted again, it loads the fragment
 * from the start and dispatches `load` or `error` again. Unlike an `<iframe>`, the element keeps its fragment when it
 * is moved, which is when it's back in the document once the code that took it out is done:
 *
 * ```js
 * // a move: the fragment keeps running, and keeps its state
 * sidebar.append(document.querySelector('web-fragment'));
 *
 * // not a move: the fragment is destroyed, and loads again a second later
 * const fragment = document.querySelector('web-fragment');
 * fragment.remove();
 * setTimeout(() => sidebar.append(fragment), 1000);
 * ```
 *
 * The element shows its fragment only in the document that loaded Web Fragments. Moving it into another document, such
 * as the one of an `<iframe>`, destroys the fragment like removing it, and the element loads again once it's moved back.
 */
export class WebFragment extends HTMLElement {
	/** The element that shows the bound fragment, for each fragment id. It can be on a page only once. */
	static #active = new Map<string, WebFragment>();
	static observedAttributes = ['fragment-id'];
	/**
	 * The element that waits for a pierced fragment to be moved into it, see portalHost(). It's the last one that asked:
	 * an app can replace an element with another one before the fragment is ready.
	 */
	static #waiting = new WeakMap<WebFragmentHost, WebFragment>();

	/** The fragments whose pierced html an element got. It's used once, so later elements don't wait for it. */
	static #arrived = new Set<string>();

	/**
	 * The fragment that this element shows, or the pierced one that it waits for. It keeps it while it's moved, lets go
	 * of it once it has left the document, see #unload(), and gets a new one when it's inserted again.
	 */
	#fragmentHost: WebFragmentHost | undefined;
	/** Whether this element waits for a pierced fragment that hasn't reached the browser yet, see #awaitPiercedFragment(). */
	#isAwaitingFragment = false;
	/** How often this element got a fragment, see #dispatchLoadEvents(). */
	#loads = 0;
	/** The document in which this element got a fragment, known once it has left that document, see adoptedCallback(). */
	#homeDocument: Document | undefined;
	/** Whether this element is in another document than that one. It gets no fragment there. */
	#isInAnotherDocument = false;
	/** Set once this element failed as a duplicate. It never loads afterwards. */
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
		if (this.#isInAnotherDocument) return;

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

		// This callback also runs when the element is moved within the document, which connects it again before the code
		// that moves it returns. So look once that code is done: an element that is still not in the document has left it.
		queueMicrotask(() => {
			if (!this.isConnected) this.#unload();
		});

		const fragmentId = this.#activeAs;
		if (fragmentId === undefined) return;
		this.#activeAs = undefined;

		// Free the id only if the element has left, for the same reason.
		queueMicrotask(() => {
			if (WebFragment.#active.get(fragmentId) !== this) return;
			if (this.#activeAs === fragmentId) return;
			WebFragment.#active.delete(fragmentId);
		});
	}

	/**
	 * Runs when this element is moved into another document, such as the one of an iframe or of a picture-in-picture
	 * window. Its fragment can't follow it there: the fragment's iframe and what the fragment registered in the host realm
	 * stay behind, and nothing tells the element when the other document goes away, so the fragment would run on. So this
	 * isn't a move: the fragment is destroyed, like the document of an `<iframe>` that is moved into another document.
	 * Unlike an `<iframe>`, the element doesn't load again over there, but once it's back.
	 *
	 * The browser passes the documents. `ownerDocument` can't tell them: reframed patches it for the elements in the DOM
	 * of a fragment, and a `<web-fragment>` can be one of them.
	 */
	adoptedCallback(oldDocument: Document, newDocument: Document) {
		// fragments work in the document in which this element got one
		if (this.#loads > 0) this.#homeDocument ??= oldDocument;
		this.#isInAnotherDocument = this.#homeDocument !== undefined && newDocument !== this.#homeDocument;
		if (this.#isInAnotherDocument) this.#unload();
	}

	/**
	 * Lets go of the fragment: once this element has left the document, for the place that it had or for another
	 * document, or when it fails as a duplicate. Like an iframe that was removed, the element has no content then, and
	 * loads from the start if it's inserted again.
	 *
	 * A fragment in this element destroys itself when it leaves the document, with this element or without it, see
	 * `<web-fragment-host>`. This element lets go of it anyway: a fragment can't run again, and an element that an app
	 * keeps for later would keep the DOM of the fragment in memory.
	 */
	#unload() {
		const fragmentHost = this.#fragmentHost;
		if (!fragmentHost) return;
		this.#fragmentHost = undefined;

		if (fragmentHost.parentNode === this.shadowRoot) {
			fragmentHost.remove();
			return;
		}

		// Otherwise it's a pierced fragment that still waits to be moved into this element. It's in the document, and
		// removing it from there is what destroys it.
		const destroy = () => {
			if (WebFragment.#waiting.get(fragmentHost) !== this) return;
			// this element is back in the document, and waits for the fragment again
			if (this.#fragmentHost === fragmentHost) return;
			WebFragment.#waiting.delete(fragmentHost);
			fragmentHost.remove();
		};
		// An app can replace this element with a new one, which gets the fragment then. The app can have inserted the new
		// one before it removed this one, and then the new one asks for the fragment only after its duplicate check, see
		// connectedCallback(). Timers run in the order in which they were set, so that check is over when this one runs.
		// An element in another document is still connected, so portalHost() would move the fragment over there as soon as
		// it's ready: that one can't wait.
		if (this.#isInAnotherDocument) destroy();
		else setTimeout(destroy);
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
		// a moved element keeps its fragment, or goes on waiting for it
		if (this.#fragmentHost || this.#isAwaitingFragment) return;

		if (this.#isPiercedLater(fragmentId)) {
			void this.#awaitPiercedFragment(fragmentId);
			return;
		}

		const fragmentSrc = this.getAttribute('src');
		let settledFragmentHost = null;

		if (this.shadowRoot?.querySelector('[data-wf-duplicate]')) {
			// In development mode the gateway renders its duplicate error into the extra elements. This one isn't a
			// duplicate anymore, so it starts over as an element that wasn't pierced.
			this.shadowRoot.replaceChildren();
		} else if (this.shadowRoot?.firstElementChild) {
			assert(
				this.shadowRoot.firstElementChild.getAttribute('fragment-id') === fragmentId,
				`<web-fragment> contains a <web-fragment-host> with mismatched fragment-id!`,
			);
			settledFragmentHost = this.shadowRoot.firstElementChild;
		} else if (!this.shadowRoot) {
			this.attachShadow({ mode: 'open' });
		}
		// Otherwise this element was in the document before, and has let go of the fragment that it had, see #unload().
		// Its shadow root is empty, so it loads the fragment like an element that is inserted for the first time.

		// Since fragments will most likely contain other block elements, they should be blocks themselves by default
		// If the host's initial html was pierced, the html already contains the following sheet.
		// However it is possible for piercing to be disabled or the web-fragment could be dynamically created and for these scenarios we create the sheet here again, even at risk of slight duplication.
		if (!hostStyleSheet) {
			hostStyleSheet = new CSSStyleSheet();
			hostStyleSheet.insertRule(':host { display: block; }');
		}
		const { adoptedStyleSheets } = this.shadowRoot!;
		if (!adoptedStyleSheets.includes(hostStyleSheet)) adoptedStyleSheets.push(hostStyleSheet);

		if (settledFragmentHost) {
			// the gateway pierced the fragment straight into this element
			this.#fragmentHost = settledFragmentHost as WebFragmentHost;
			WebFragment.#arrived.add(fragmentId);
			void this.#dispatchLoadEvents(this.#fragmentHost, Promise.resolve());
			return;
		}

		const piercedWebFragmentHost = document.querySelector(
			`web-fragment-host[fragment-id="${fragmentId}"]`,
		) as WebFragmentHost;
		if (piercedWebFragmentHost) {
			this.#fragmentHost = piercedWebFragmentHost;
			WebFragment.#arrived.add(fragmentId);
			WebFragment.#waiting.set(piercedWebFragmentHost, this);
			// <web-fragment> is defined before <web-fragment-host>, so if this element was in the page before
			// initializeWebFragments(), the host isn't upgraded yet and has no portalHost().
			const portaled = customElements
				.whenDefined('web-fragment-host')
				.then(() => piercedWebFragmentHost.portalHost(this.shadowRoot!));
			void this.#dispatchLoadEvents(piercedWebFragmentHost, portaled);
		} else {
			// There is no <web-fragment-host> element in the document that could be adopted into this <web-fragment>.
			// Instantiate a new <web-fragment-host> element to fetch the fragment
			const fragmentHost = document.createElement('web-fragment-host') as WebFragmentHost;
			fragmentHost.setAttribute('fragment-id', fragmentId);
			if (fragmentSrc) {
				fragmentHost.setAttribute('src', fragmentSrc);
			}
			this.#fragmentHost = fragmentHost;
			this.shadowRoot?.appendChild(fragmentHost);
			void this.#dispatchLoadEvents(fragmentHost, Promise.resolve());
		}
	}

	/**
	 * Whether the gateway pierces the fragment into this page, and it hasn't reached the browser yet.
	 *
	 * It can come in this element, if the parser is still in it, or at the end of the body.
	 */
	#isPiercedLater(fragmentId: string): boolean {
		return (
			isPageArriving() &&
			!WebFragment.#arrived.has(fragmentId) &&
			isBoundFragment(this) &&
			isPiercedIntoPage(fragmentId) &&
			!this.shadowRoot?.firstElementChild &&
			!document.querySelector(`web-fragment-host[fragment-id="${fragmentId}"]`)
		);
	}

	/**
	 * Waits for the pierced fragment instead of requesting it a second time. If it doesn't come, for example because the
	 * app shell has no `</body>` tag, this element fetches the fragment once the page has arrived.
	 *
	 * This element must not get a shadow root before, or the parser can't attach the one with the fragment.
	 */
	async #awaitPiercedFragment(fragmentId: string) {
		this.#isAwaitingFragment = true;
		await waitWhile(() => this.isConnected && this.#isPiercedLater(fragmentId));
		this.#isAwaitingFragment = false;
		// An element that has left the document, or that isn't the one that shows the fragment anymore, gets none.
		if (this.isConnected && this.#activeAs === fragmentId && !this.#isInAnotherDocument) this.#load(fragmentId);
	}

	/**
	 * Fails because another <web-fragment> in the page shows this bound fragment. Both would show the same thing,
	 * because a bound fragment is loaded from the page's URL, and both would control the page's location.
	 *
	 * This element can still have a fragment of its own: it left the document, the other element took its place, and it
	 * came back before the code that took it out was done, which keeps a fragment. It lets go of that one.
	 */
	#fail(fragmentId: string) {
		this.#failed = true;
		this.#unload();
		const error = new Error(
			`Web Fragments: this page contains more than one bound <web-fragment fragment-id="${fragmentId}">. ` +
				"A bound fragment shares the page's location, so only the first element shows it. " +
				'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
				'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once',
		);
		console.error(error.message);
		this.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
	}

	/**
	 * Dispatches `load` or `error` once the fragment has loaded or failed to load, unless this element has let go of the
	 * fragment by then. It's called each time that this element gets a fragment, so an element that is moved fires no
	 * second event, and one that is inserted again does.
	 */
	async #dispatchLoadEvents(fragmentHost: WebFragmentHost, portaled: Promise<void>) {
		// An element that left the document for a moment can get the pierced fragment a second time, which it waited for
		// before, see #unload(). Only the last call reports then.
		const load = ++this.#loads;
		const isStillShown = () => this.#loads === load && this.#fragmentHost === fragmentHost;

		// <web-fragment> is defined before <web-fragment-host>, so the host might not be upgraded yet.
		await customElements.whenDefined('web-fragment-host');

		fragmentHost[fragmentLoaded].then(
			// A pierced fragment can finish loading before it's portaled into this element, so wait for that too.
			() =>
				portaled.then(() => {
					// Nothing has loaded in this element if the pierced fragment didn't get here, because the app shell removed
					// it from the document, see portalHost().
					if (isStillShown() && fragmentHost.parentNode === this.shadowRoot) this.dispatchEvent(new Event('load'));
				}),
			(error) => {
				if (isStillShown()) this.dispatchEvent(new ErrorEvent('error', { error, message: error?.message }));
			},
		);
	}
}
