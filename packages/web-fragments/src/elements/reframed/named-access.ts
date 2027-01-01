import type { ReframedShadowRoot } from './reframed';

/**
 * The elements that are global variables by their `name` too, and not only by their `id`. The name of an iframe gives its
 * window instead.
 */
const NAMED_ELEMENTS = ['embed', 'form', 'img', 'object'];
const HAS_NAME = ['[id]', 'iframe', ...NAMED_ELEMENTS.map((tagName) => `${tagName}[name]`)].join();

/** How many names there can be before we look for the ones that aren't used anymore. */
const FIRST_CLEANUP = 1_000;

const updaters = new WeakMap<Document, () => void>();

/**
 * Makes the elements of a fragment available as global variables, like browsers do for the elements of a document:
 *
 * ```html
 * <div id="cart"></div>
 * <script>
 *   cart.append('Your cart is empty');
 * </script>
 * ```
 *
 * The iframes of the fragment are available as `frames[0]` and `frames.name` too, and `window.length` counts them. That
 * also works for the ones from another origin. But code in an iframe still can't find itself in its `parent`, which is the
 * app shell. See `exportNamedIframes` for that. The iframes that it moves out of the fragment aren't counted here.
 *
 * See https://html.spec.whatwg.org/multipage/nav-history-apis.html#named-access-on-the-window-object
 *
 * Browsers look these names up in the window's own document, which is empty for a fragment. They don't allow changing the
 * prototypes of `window`, so a Proxy can't look them up in the fragment instead. What they do allow is adding properties
 * to `Window.prototype`. That's almost where the native ones are, so a variable of the fragment with the same name wins.
 *
 * Elements and names of iframes that a script adds are available after a microtask, or in the next script. `length` and
 * `frames[0]` are always up to date.
 */
export function initializeNamedAccess(
	iframeWindow: Window & typeof globalThis,
	root: ReframedShadowRoot,
	wfDocumentElement: HTMLElement,
	signal: AbortSignal,
) {
	const windowPrototype = iframeWindow.Window.prototype;
	const names = new Set<string>();
	// names that more than one element might have, for which the browser returns a list
	const repeated = new Set<string>();
	let nextCleanup = FIRST_CLEANUP;

	// in the order in which they were inserted, like in `window.frames`
	const iframes = new Set<HTMLIFrameElement>();
	const iframeNames = new Set<string>();
	let indexes = 0;

	function find(name: string): Element | NodeListOf<Element> | Window | null | undefined {
		if (iframeNames.has(name)) {
			for (const iframe of getIframes()) if (iframe.getAttribute('name') === name) return iframe.contentWindow;
			iframeNames.delete(name);
		}

		if (!repeated.has(name)) {
			const element = root.getElementById(name);
			if (element) return element;
		}

		const value = `"${CSS.escape(name)}"`;
		const elements = wfDocumentElement.querySelectorAll(
			`[id=${value}], ${NAMED_ELEMENTS.map((tagName) => `${tagName}[name=${value}]`).join()}`,
		);
		if (elements.length > 1) return elements;
		repeated.delete(name);
		return elements[0];
	}

	function add(name: string) {
		if (names.has(name)) {
			repeated.add(name);
			return;
		}
		// the properties that every window has win
		if (Object.hasOwn(windowPrototype, name) || name in iframeWindow.EventTarget.prototype) return;

		names.add(name);
		// unlike Object.defineProperty(), this doesn't throw an error if the fragment froze its globals
		Reflect.defineProperty(windowPrototype, name, {
			configurable: true,
			get() {
				const found = find(name);
				if (found === undefined) remove(name);
				return found;
			},
			set: replaceWith(name),
		});
	}

	/** Returns a setter that replaces the property with a variable of the fragment. */
	function replaceWith(name: string) {
		return function (this: unknown, value: unknown) {
			// `this` can also be an object that inherits from `window`
			Object.defineProperty(this ?? iframeWindow, name, {
				value,
				configurable: true,
				enumerable: true,
				writable: true,
			});
		};
	}

	function getIframes(): HTMLIFrameElement[] {
		update(observer.takeRecords());
		return [...iframes];
	}

	function addIframe(iframe: HTMLIFrameElement) {
		// an iframe that was inserted again is the last one
		iframes.delete(iframe);
		iframes.add(iframe);
		addIndexes();
	}

	function addIndexes() {
		// One more than there are, so that a script can use an iframe right after inserting it. The browser asks the prototype
		// for the indexes that the window itself doesn't have.
		for (; indexes <= iframes.size; indexes++) {
			const index = indexes;
			// this property also stands in for an element with this number as its id
			names.delete(`${index}`);
			Reflect.defineProperty(windowPrototype, index, {
				configurable: true,
				get(this: unknown) {
					// like in browsers, the prototype itself has only the names
					const iframe = this === windowPrototype ? undefined : getIframes()[index];
					return iframe ? iframe.contentWindow : find(`${index}`);
				},
			});
		}
	}

	function remove(name: string) {
		names.delete(name);
		repeated.delete(name);
		Reflect.deleteProperty(windowPrototype, name);
	}

	function addElement(element: Element) {
		const id = element.getAttribute('id');
		if (id) add(id);
		const isIframe = element.localName === 'iframe';
		if (!isIframe && !NAMED_ELEMENTS.includes(element.localName)) return;
		const name = element.getAttribute('name');
		if (!name) return;
		if (isIframe) iframeNames.add(name);
		if (name !== id) add(name);
	}

	function addInserted(element: Element) {
		addElement(element);
		if (element.localName === 'iframe') addIframe(element as HTMLIFrameElement);
	}

	function update(records: MutationRecord[]) {
		for (const { type, target, addedNodes } of records) {
			if (type === 'attributes') {
				addElement(target as Element);
				continue;
			}
			for (const node of addedNodes) {
				if (node.nodeType !== Node.ELEMENT_NODE) continue;
				addInserted(node as Element);
				if (node.firstChild) (node as Element).querySelectorAll(HAS_NAME).forEach(addInserted);
			}
		}
		for (const iframe of iframes) if (!wfDocumentElement.contains(iframe)) iframes.delete(iframe);

		// Some apps generate new ids all the time. Forget the ones that are gone, so that they don't pile up.
		if (names.size > nextCleanup) {
			const used = new Set<string | null>();
			for (const element of wfDocumentElement.querySelectorAll(HAS_NAME)) {
				used.add(element.getAttribute('id')).add(element.getAttribute('name'));
			}
			for (const name of names) if (!used.has(name)) remove(name);
			for (const name of iframeNames) if (!used.has(name)) iframeNames.delete(name);
			nextCleanup = Math.max(FIRST_CLEANUP, names.size * 2);
		}
	}

	// The observer of the iframe is the native one. The app shell might have patched its own: with zone.js, every change in
	// the fragment would trigger the change detection of an Angular app shell.
	const observer = new iframeWindow.MutationObserver(update);
	observer.observe(wfDocumentElement, {
		subtree: true,
		childList: true,
		attributes: true,
		attributeFilter: ['id', 'name'],
	});
	wfDocumentElement.querySelectorAll(HAS_NAME).forEach(addInserted);
	addIndexes();
	Object.defineProperty(iframeWindow, 'length', {
		configurable: true,
		enumerable: true,
		get: () => getIframes().length,
		set: replaceWith('length'),
	});

	signal.addEventListener('abort', () => observer.disconnect(), { once: true });
	updaters.set(iframeWindow.document, () => update(observer.takeRecords()));
}

/**
 * Makes the elements available that were added since the last microtask. Call it before a script of the fragment runs.
 */
export function updateNamedAccess(iframeDocument: Document) {
	updaters.get(iframeDocument)?.();
}
