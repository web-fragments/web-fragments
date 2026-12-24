import type { FragmentDocument } from './fragment-document';
import { isHtmlElement } from './scripts';

/**
 * Runs the code in event handler attributes (`onclick="..."`) and `javascript:` urls in the fragment's realm.
 *
 * The elements of a fragment belong to the main document, so the browser would compile this code in the host's realm.
 * See SCRIPT-EXECUTION.md.
 */
export function initializeEventHandlerAttributes(root: ShadowRoot, fragmentDocument: FragmentDocument) {
	const compileOnPath = (event: Event) => {
		fragmentDocument.currentEvent = event;
		const { type } = event;
		const attribute = `on${type}`;
		let isLinkFound = type !== 'click';
		// This runs for every event, and is several times faster than `composedPath()`. The target is the element in the
		// fragment's DOM, or the host of the nested shadow root that it's in.
		let target = event.target as Node | null;
		if ((target as Element).shadowRoot) target = event.composedPath()[0] as Node;
		while (target && target !== root) {
			if (target.nodeType === Node.ELEMENT_NODE) {
				if (nativeHasAttribute.call(target, attribute)) {
					compileEventHandlerAttribute(target as Element, attribute, fragmentDocument);
				}
				if (!isLinkFound && isLink(target as Element)) {
					isLinkFound = true;
					retargetJavaScriptUrl(target as Element, 'href', 'target', fragmentDocument);
				}
			}
			target = target.parentNode ?? ((target as ShadowRoot).host || null);
		}
	};
	// The capture listeners of the shadow root run before any handler of an element in it.
	for (const type of eventTypes)
		nativeAddEventListener.call(root, type, compileOnPath, { capture: true, passive: true });

	const onSubmit = (event: Event) => {
		const { submitter } = event as SubmitEvent;
		if (submitter?.hasAttribute('formaction')) {
			retargetJavaScriptUrl(submitter, 'formaction', 'formtarget', fragmentDocument);
		} else {
			retargetJavaScriptUrl(event.composedPath()[0] as Element, 'action', 'target', fragmentDocument);
		}
	};
	nativeAddEventListener.call(root, 'submit', onSubmit, { capture: true, passive: true });
}

/** The events that elements have a handler attribute for. */
const eventTypes = new Set(
	[HTMLElement.prototype, Element.prototype, SVGElement.prototype]
		.flatMap((prototype) => Object.keys(prototype))
		.filter((property) => property.startsWith('on'))
		.map((property) => property.slice(2)),
);

/** Attributes of the body element that set the handlers of the window. */
const windowEventHandlers = new Set(
	['onblur', 'onerror', 'onfocus', 'onload', 'onresize', 'onscroll'].concat(
		Object.keys(HTMLBodyElement.prototype).filter((property) => property.startsWith('on')),
	),
);

/**
 * Makes the event handler attributes and properties of the fragment's body element set the handlers of the window.
 */
export function patchBodyEventHandlers(body: Element, fragmentDocument: FragmentDocument) {
	const { window } = fragmentDocument;
	for (const property of windowEventHandlers) {
		Object.defineProperty(body, property, {
			configurable: true,
			get: () => Reflect.get(window, property),
			set(value) {
				Reflect.set(window, property, value);
			},
		});
	}
	const setAttribute = body.setAttribute;
	body.setAttribute = (name, value) => {
		setAttribute.call(body, name, value);
		if (/^on/i.test(name)) compileEventHandlerAttributes(body, fragmentDocument);
	};
}

/** The handlers that were compiled from an attribute, by element and attribute. */
const compiledHandlers = new WeakMap<Element, Map<string, string>>();

export function hasEventHandlerAttribute(element: Element): boolean {
	return element.hasAttributes() && element.getAttributeNames().some((name) => name.startsWith('on'));
}

/**
 * Compiles all event handler attributes of an element.
 *
 * @param isNew whether the fragment's code can't have seen the element yet
 */
export function compileEventHandlerAttributes(element: Element, fragmentDocument: FragmentDocument, isNew = false) {
	if (!element.hasAttributes()) return;
	for (const name of element.getAttributeNames()) {
		if (name.startsWith('on')) compileEventHandlerAttribute(element, name, fragmentDocument, isNew);
	}
}

function compileEventHandlerAttribute(
	element: Element,
	attribute: string,
	fragmentDocument: FragmentDocument,
	isNew = false,
) {
	const code = element.getAttribute(attribute)!;
	let compiled = compiledHandlers.get(element);
	if (!compiled) compiledHandlers.set(element, (compiled = new Map()));
	if (compiled.get(attribute) === code) return;

	if (isHtmlElement(element, 'wf-body') && windowEventHandlers.has(attribute)) {
		compiled.set(attribute, code);
		fragmentDocument.setWindowEventHandler(attribute, code);
		return;
	}
	if (!(attribute in element)) return;

	const isFirst = !compiled.has(attribute);
	compiled.set(attribute, code);
	const handler = fragmentDocument.compileEventHandler(element, attribute, code);
	const property = attribute as 'onclick';
	if (handler && isFirst && !isNew) {
		// If the fragment's code has set the property since, then that handler replaced the one of the attribute. Reading
		// it is slow, because it makes the browser compile the attribute.
		const current = (element as HTMLElement)[property];
		if (current && !isCompiledFromAttribute(current)) return;
	}
	(element as HTMLElement)[property] = handler;
}

/** Only the host's realm compiles functions from attributes on its own. */
function isCompiledFromAttribute(handler: Function): boolean {
	return Object.getPrototypeOf(handler) === Function.prototype && /^function on\w+\(/.test(String(handler));
}

function isLink({ localName }: Element) {
	return localName === 'a' || localName === 'area';
}

/**
 * Lets the browser run a `javascript:` url of a link or a form in the fragment's iframe, by making it the target.
 */
function retargetJavaScriptUrl(
	element: Element,
	urlAttribute: string,
	attribute: string,
	fragmentDocument: FragmentDocument,
) {
	// the url of an svg link can be animated
	const { href } = element as Partial<SVGAElement>;
	const url = typeof href === 'object' ? href.animVal : element.getAttribute(urlAttribute);
	// the url parser ignores control characters and spaces before the scheme, and tabs and newlines in it
	if (!url || !/^[\0-\x20]*javascript:/i.test(url.replace(/[\t\n\r]/g, ''))) return;

	const target = element.getAttribute(attribute);
	if (target && !/^_(self|parent|top)$/i.test(target)) return;

	const { name, restore } = fragmentDocument.setUniqueName();
	element.setAttribute(attribute, name);
	// The browser follows the link once all listeners ran.
	setTimeout(() => {
		if (target === null) element.removeAttribute(attribute);
		else element.setAttribute(attribute, target);
		restore();
	});
}

const nativeHasAttribute = Element.prototype.hasAttribute;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
