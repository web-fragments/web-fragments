import type { ReframedShadowRoot } from './reframed';

/**
 * The elements that are global variables by their `name` too, and not only by their `id`. The name of an iframe gives its
 * window instead, see `exportNamedIframes` for those.
 */
const NAMED_ELEMENTS = ['embed', 'form', 'img', 'object'];
const HAS_NAME = ['[id]', ...NAMED_ELEMENTS.map((tagName) => `${tagName}[name]`)].join();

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
 * See https://html.spec.whatwg.org/multipage/nav-history-apis.html#named-access-on-the-window-object
 *
 * Browsers look these names up in the window's own document, which is empty for a fragment. They don't allow changing the
 * prototypes of `window`, so a Proxy can't look them up in the fragment instead. What they do allow is adding properties
 * to `Window.prototype`. That's almost where the native ones are, so a variable of the fragment with the same name wins.
 *
 * Elements that a script adds are available after a microtask, or in the next script.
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

	function find(name: string): Element | NodeListOf<Element> | undefined {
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
			set(this: unknown, value: unknown) {
				// `this` can also be an object that inherits from `window`
				Object.defineProperty(this ?? iframeWindow, name, {
					value,
					configurable: true,
					enumerable: true,
					writable: true,
				});
			},
		});
	}

	function remove(name: string) {
		names.delete(name);
		repeated.delete(name);
		Reflect.deleteProperty(windowPrototype, name);
	}

	function addElement(element: Element) {
		const id = element.getAttribute('id');
		if (id) add(id);
		if (!NAMED_ELEMENTS.includes(element.localName)) return;
		const name = element.getAttribute('name');
		if (name && name !== id) add(name);
	}

	function update(records: MutationRecord[]) {
		for (const { type, target, addedNodes } of records) {
			if (type === 'attributes') {
				addElement(target as Element);
				continue;
			}
			for (const node of addedNodes) {
				if (node.nodeType !== Node.ELEMENT_NODE) continue;
				addElement(node as Element);
				if (node.firstChild) (node as Element).querySelectorAll(HAS_NAME).forEach(addElement);
			}
		}

		// Some apps generate new ids all the time. Forget the ones that are gone, so that they don't pile up.
		if (names.size > nextCleanup) {
			const used = new Set<string | null>();
			for (const element of wfDocumentElement.querySelectorAll(HAS_NAME)) {
				used.add(element.getAttribute('id')).add(element.getAttribute('name'));
			}
			for (const name of names) if (!used.has(name)) remove(name);
			nextCleanup = Math.max(FIRST_CLEANUP, names.size * 2);
		}
	}

	wfDocumentElement.querySelectorAll(HAS_NAME).forEach(addElement);

	// The observer of the iframe is the native one. The app shell might have patched its own: with zone.js, every change in
	// the fragment would trigger the change detection of an Angular app shell.
	const observer = new iframeWindow.MutationObserver(update);
	observer.observe(wfDocumentElement, {
		subtree: true,
		childList: true,
		attributes: true,
		attributeFilter: ['id', 'name'],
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
