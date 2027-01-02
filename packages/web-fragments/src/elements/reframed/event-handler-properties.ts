import { getInternalReference } from './iframe-patches';

/**
 * Makes the event handler properties of a fragment's window and document (`window.onresize`, `document.onclick`) and
 * the handlers of its `<body>` (`<body onload>`) work like in a page of its own.
 *
 * The browser calls these handlers only for the events of the hidden iframe's window and document, and most events
 * never happen there. So their handlers are called by a listener that is added with the patched `addEventListener()`.
 */

/**
 * Events of the fragment's own window that the patched `addEventListener()` listens to only there. The browser's own
 * properties handle them.
 */
const iframeOnlyEvents = new Set(['load', 'popstate', 'beforeunload', 'unload']);

/**
 * Other events that the browser fires on the iframe's window, whose handlers the browser's own properties call too.
 *
 * The value says whether the handler also gets the browser's event of the same type on the main window, like a listener
 * does. It doesn't if that event is about the same thing, such as a change of the storage, because the handler would be
 * called twice, or if it's about the host page's own code, such as an error.
 */
const iframeWindowEvents = new Map([
	['afterprint', false],
	['beforeprint', false],
	['error', false],
	['hashchange', true],
	['languagechange', false],
	['message', true],
	['messageerror', true],
	['offline', false],
	['online', false],
	['pagehide', false],
	['pagereveal', false],
	['pageshow', false],
	['pageswap', false],
	['rejectionhandled', false],
	['securitypolicyviolation', true],
	['storage', false],
	['unhandledrejection', false],
]);

/** The browser also reports what the fragment's code violates on the iframe's document. */
const iframeDocumentEvents = new Map([['securitypolicyviolation', true]]);

/** The only event types that aren't the name of the property without `on`. */
const prefixedEventTypes = new Map([
	['onwebkitanimationend', 'webkitAnimationEnd'],
	['onwebkitanimationiteration', 'webkitAnimationIteration'],
	['onwebkitanimationstart', 'webkitAnimationStart'],
	['onwebkittransitionend', 'webkitTransitionEnd'],
]);

type EventListenerMethods = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

export function patchEventHandlerProperties(iframeDocument: Document, methods: EventListenerMethods) {
	const iframeWindow = iframeDocument.defaultView as Window & typeof globalThis;

	patchProperties(iframeWindow, iframeWindow, iframeWindowEvents);
	// Other documents of the fragment, for example of a DOMParser, inherit these properties too, and keep the browser's.
	patchProperties(iframeDocument, iframeWindow.Document.prototype, iframeDocumentEvents);

	function patchProperties(target: Window | Document, propertiesOwner: object, iframeEvents: Map<string, boolean>) {
		for (const property of Object.keys(propertiesOwner)) {
			if (!property.startsWith('on') || iframeOnlyEvents.has(property.slice(2))) continue;

			const native = Object.getOwnPropertyDescriptor(propertiesOwner, property);
			if (!native?.get || !native.set) continue;

			const type = prefixedEventTypes.get(property) ?? property.slice(2);
			const handler = createEventHandler(target, type, methods, iframeEvents.get(type) === false);

			// like for every property of the window, no `this` means the window
			const isTarget = (self: unknown) => (self ?? iframeWindow) === target;

			// As proxies, the accessors are still functions of the fragment's realm, and have the same name.
			Object.defineProperty(propertiesOwner, property, {
				...native,
				get: new Proxy(native.get, {
					apply: (nativeGet, self, args) => (isTarget(self) ? handler.get() : Reflect.apply(nativeGet, self, args)),
				}),
				set: new Proxy(native.set, {
					apply(nativeSet, self, args) {
						if (!isTarget(self) || iframeEvents.has(type)) Reflect.apply(nativeSet, self, args);
						if (isTarget(self)) handler.set(args[0]);
					},
				}),
			});
		}
	}
}

/** An event handler that is called by a listener, which is added as long as there is a handler. */
function createEventHandler(
	target: EventTarget,
	type: string,
	{ addEventListener, removeEventListener }: EventListenerMethods,
	ignoresEventsOfBrowser: boolean,
) {
	let handler: unknown = null;

	const listener = (event: Event) => {
		// the fragment's own event is the one that the browser fires on the iframe's window
		if (ignoresEventsOfBrowser && event.isTrusted) return;
		callEventHandler(target, handler, event);
	};

	return {
		get: () => handler,
		set(value: unknown) {
			const newHandler = typeof value === 'function' || typeof value === 'object' ? value : null;
			// Like in the browser, a handler that replaces another one keeps its position among the other listeners.
			if (newHandler && !handler) addEventListener.call(target, type, listener);
			if (!newHandler && handler) removeEventListener.call(target, type, listener);
			handler = newHandler;
		},
	};
}

/** https://html.spec.whatwg.org/#the-event-handler-processing-algorithm */
function callEventHandler(target: EventTarget, handler: unknown, event: Event) {
	// the browser accepts any object as a handler, and never calls it
	if (typeof handler !== 'function') return;

	const isErrorOfWindow = event.type === 'error' && 'lineno' in event && 'document' in target;
	if (isErrorOfWindow) {
		const { message, filename, lineno, colno, error } = event as ErrorEvent;
		if (handler.call(target, message, filename, lineno, colno, error) === true) event.preventDefault();
	} else if (handler.call(target, event) === false) {
		event.preventDefault();
	}
}

/** The handlers of a `<body>` or `<frameset>` that are those of the window. */
const windowHandlersOfBody = new Set([
	// Firefox has these only on the prototype of all html elements
	...['onblur', 'onerror', 'onfocus', 'onload', 'onresize', 'onscroll'],
	...Object.keys(HTMLBodyElement.prototype).filter((property) => property.startsWith('on')),
]);

/**
 * Makes the handlers of a fragment's `<body>` the handlers of the fragment's window.
 *
 * To the browser, the `<wf-body>` in a fragment's DOM is an element like any other, so it has handlers of its own. Those
 * of a new `<body>` or `<frameset>` belong to the main window, because it's an element of the main document.
 */
export function patchBodyEventHandlers(body: Element, iframeDocument: Document) {
	const iframeWindow = iframeDocument.defaultView;
	// the fragment was removed
	if (!iframeWindow) return;

	for (const property of windowHandlersOfBody) {
		Object.defineProperty(body, property, {
			configurable: true,
			enumerable: true,
			get: () => Reflect.get(iframeWindow, property),
			set(handler) {
				Reflect.set(iframeWindow, property, handler);
			},
		});
	}

	const { setAttribute, removeAttribute } = body;
	body.setAttribute = function (name, value) {
		const property = String(name).toLowerCase();
		if (!windowHandlersOfBody.has(property)) return setAttribute.call(this, name, value);
		keepNativeHandler(body, property, () => setAttribute.call(this, name, value));
		setHandlerFromAttribute(body, property, iframeDocument);
	};
	body.removeAttribute = function (name) {
		const property = String(name).toLowerCase();
		if (!windowHandlersOfBody.has(property) || !body.hasAttribute(name)) return removeAttribute.call(this, name);
		keepNativeHandler(body, property, () => removeAttribute.call(this, name));
		Reflect.set(iframeWindow, property, null);
	};
}

/** Sets the handlers of the fragment's window that its html has as attributes of the `<body>`. */
export function setHandlersFromBodyAttributes(body: Element, iframeDocument: Document) {
	for (const property of body.getAttributeNames()) {
		if (!windowHandlersOfBody.has(property)) continue;
		// the browser would run the handler in the main window, for events of the element
		Reflect.set(Object.getPrototypeOf(body), property, null, body);
		setHandlerFromAttribute(body, property, iframeDocument);
	}
}

/** Changes an attribute, but not the handler that the browser sets for it, which is one of the main window's realm. */
function keepNativeHandler(body: Element, property: string, changeAttribute: () => void) {
	const nativeProperties = Object.getPrototypeOf(body);
	const handler = Reflect.get(nativeProperties, property, body);
	changeAttribute();
	Reflect.set(nativeProperties, property, handler ?? null, body);
}

/**
 * Lets the browser compile the code of a handler attribute in the fragment's realm, by setting it on the real `<body>`
 * of the iframe. So syntax errors and the Content Security Policy are handled like in any page.
 */
function setHandlerFromAttribute(body: Element, property: string, iframeDocument: Document) {
	const iframeWindow = iframeDocument.defaultView;
	if (!iframeWindow) return;

	const iframeBody = getInternalReference(iframeDocument, 'body');
	iframeBody.setAttribute(property, body.getAttribute(property)!);
	const handler = Reflect.get(iframeBody, property);
	iframeBody.removeAttribute(property);
	// Firefox keeps the handler of an attribute that is removed
	Reflect.set(iframeBody, property, null);
	Reflect.set(iframeWindow, property, handler);
}
