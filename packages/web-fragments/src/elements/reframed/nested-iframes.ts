/**
 * Nested iframes: iframes that a fragment inserts into its own DOM.
 *
 * The fragment's DOM lives in a shadow root, and browsers leave iframes in shadow trees out of their parent window's
 * `frames`: `window.frames[name]`, `window[index]` and `window.length` only see iframes in the document tree
 * (https://html.spec.whatwg.org/multipage/nav-history-apis.html#document-tree-child-navigables).
 * Code running inside such an iframe that looks itself up in its parent therefore fails. For example Stripe.js checks
 * `window.parent.frames[window.name] === window.self` in each of its cross-origin iframes, and refuses to render
 * if the check fails. Being cross-origin, that code can't be patched.
 *
 * So instead of inserting a named iframe into the shadow tree, we insert a `<slot>` placeholder there, and append the
 * iframe to the light DOM of the closest ancestor of the fragment that is in the document tree (usually
 * `<web-fragment>`). Each shadow root in between gets a relay `<slot>` so the iframe is assigned to the placeholder
 * and rendered exactly where the fragment inserted it. The iframe is then a regular child frame of the main window.
 *
 * We only do this for iframes that have a name, because only named iframes can be looked up by name, and moving an
 * iframe out of the fragment's shadow tree has side effects the fragment might notice: the fragment's stylesheets no
 * longer match it (only `::slotted()` does), its `parentNode` is the light DOM host, and a query on its container
 * doesn't find it.
 */

// Only type imports: this module is loaded on demand, and importing code from the eagerly loaded modules would split
// them into a shared chunk, which costs every app bytes. The values it needs come in through createNestedIframes().
import type { NestedIframes, ReframedShadowRoot } from './reframed';

type UnpatchedNodeProto = Pick<Node, 'appendChild' | 'insertBefore' | 'replaceChild' | 'getRootNode'>;

/** The DOM methods as the browser implements them, before reframed patched them. */
let unpatched: UnpatchedNodeProto;
/** Returns the window of a fragment's reframed iframe. */
let getFragmentWindow: (root: ShadowRoot) => Window | null | undefined;

const PLACEHOLDER_PREFIX = 'wf-iframe-';
let placeholderCounter = 0;

type ProjectedIframe = {
	iframe: HTMLIFrameElement;
	/** The slot in the fragment's DOM that marks where the iframe renders. */
	placeholder: HTMLSlotElement;
	/** Slots that relay the iframe through the shadow roots between the fragment and its light DOM home. */
	relaySlots: HTMLSlotElement[];
	/** The element in the document tree whose light DOM holds the iframe, or null while the placeholder is detached. */
	home: Element | null;
	/** The fragment window on which the iframe's name is defined, see exposeByName(). */
	exposedOn: Window | null;
	/** The getter of that property, unless the fragment replaced it */
	exposedGetter?: () => Window | null;
};

type FragmentIframes = {
	/** The iframes whose placeholder is currently in the fragment's DOM, or was the last time we checked. */
	active: Set<ProjectedIframe>;
	observer: MutationObserver;
};

const projectedIframeByPlaceholder = new WeakMap<HTMLSlotElement, ProjectedIframe>();
const fragmentIframesByRoot = new WeakMap<ShadowRoot, FragmentIframes>();
const projectedIframeByIframe = new WeakMap<HTMLIFrameElement, ProjectedIframe>();
const rootsWithNestedIframes = new WeakSet<ShadowRoot>();
/** The FragmentIframes of the fragments that projected iframes and weren't destroyed yet. */
const activeFragmentIframes = new Set<FragmentIframes>();

function isNamedIframe(node: Node): node is HTMLIFrameElement {
	return node.nodeName === 'IFRAME' && !!(node as HTMLIFrameElement).getAttribute('name');
}

function isPlaceholder(node: Node): node is HTMLSlotElement {
	return node.nodeName === 'SLOT' && projectedIframeByPlaceholder.has(node as HTMLSlotElement);
}

function getFragmentIframes(root: ReframedShadowRoot): FragmentIframes {
	let fragmentIframes = fragmentIframesByRoot.get(root);
	if (!fragmentIframes) {
		// The fragment can remove a placeholder (or its ancestor) with any DOM API, so we watch the whole fragment DOM.
		const observer = new MutationObserver(() => syncProjectedIframes(root));
		observer.observe(root, { childList: true, subtree: true });
		fragmentIframes = { active: new Set(), observer };
		fragmentIframesByRoot.set(root, fragmentIframes);
		activeFragmentIframes.add(fragmentIframes);
	}
	return fragmentIframes;
}

/**
 * Prepares a node that's about to be inserted into a fragment's DOM: replaces named iframes in it with placeholders.
 *
 * Call flushNestedIframes() right after the insertion to attach the iframes in the light DOM, so that they load.
 *
 * @returns `replacement`: the placeholder to insert instead of `node` if `node` is itself a named iframe;
 * or null if `node` holds no named iframes.
 */
function prepareNestedIframes(node: Node, root: ReframedShadowRoot): { replacement: Node | null } | null {
	if (isNamedIframe(node)) {
		rootsWithNestedIframes.add(root);
		return { replacement: createPlaceholder(node) };
	}

	const descendants = (node as Partial<ParentNode>).querySelectorAll?.('iframe[name], slot');
	if (!descendants?.length) return null;

	let found = false;
	descendants.forEach((element) => {
		if (isNamedIframe(element)) {
			found = true;
			const placeholder = createPlaceholder(element);
			unpatched.replaceChild.call(element.parentNode!, placeholder, element);
		} else if (isPlaceholder(element)) {
			// a subtree that held projected iframes is being inserted again
			found = true;
		}
	});

	if (!found) return null;
	rootsWithNestedIframes.add(root);
	return { replacement: null };
}

/**
 * Attaches the iframes of a fragment right after a node was inserted into its DOM, so that the fragment can use
 * `iframe.contentWindow` right away, like it can for an iframe it inserts.
 */
function flushNestedIframes(root: ReframedShadowRoot) {
	if (rootsWithNestedIframes.has(root)) {
		syncProjectedIframes(root);
	}
}

function createPlaceholder(iframe: HTMLIFrameElement): HTMLSlotElement {
	// the fragment moves an iframe that's already projected: forget its old placeholder
	const previous = projectedIframeByIframe.get(iframe);
	if (previous) forget(previous);

	const placeholder = document.createElement('slot');
	placeholder.name = `${PLACEHOLDER_PREFIX}${++placeholderCounter}`;
	iframe.slot = placeholder.name;
	const projectedIframe: ProjectedIframe = { iframe, placeholder, relaySlots: [], home: null, exposedOn: null };
	projectedIframeByPlaceholder.set(placeholder, projectedIframe);
	projectedIframeByIframe.set(iframe, projectedIframe);
	return placeholder;
}

/** Stops tracking an iframe, and removes its placeholder and relay slots, but not the iframe. */
function forget(projectedIframe: ProjectedIframe) {
	detach(projectedIframe, false);
	projectedIframeByPlaceholder.delete(projectedIframe.placeholder);
	if (projectedIframeByIframe.get(projectedIframe.iframe) === projectedIframe) {
		projectedIframeByIframe.delete(projectedIframe.iframe);
	}
	for (const fragmentIframes of activeFragmentIframes) {
		fragmentIframes.active.delete(projectedIframe);
	}
	projectedIframe.placeholder.remove();
}

/**
 * Projects the named iframes that are already in the fragment's DOM, for example the ones in a pierced fragment's html.
 *
 * The iframes reload once. We can't keep their state with `moveBefore()`: Chromium decides whether a frame can be found
 * by name when the iframe is inserted, and an iframe moved out of a shadow tree with `moveBefore()` still can't be.
 */
function projectExistingIframes(root: ReframedShadowRoot) {
	const iframes = [...root.querySelectorAll('iframe[name]')] as HTMLIFrameElement[];
	if (iframes.length === 0) return;

	for (const iframe of iframes) {
		const placeholder = createPlaceholder(iframe);
		unpatched.insertBefore.call(iframe.parentNode!, placeholder, iframe);
	}
	rootsWithNestedIframes.add(root);
	syncProjectedIframes(root);
}

/**
 * Attaches the iframes whose placeholders are in the fragment's DOM, and detaches the ones whose placeholders were
 * removed from it, just like the browser loads and unloads an iframe that's inserted or removed.
 */
function syncProjectedIframes(root: ReframedShadowRoot) {
	const fragmentIframes = getFragmentIframes(root);

	// pick up placeholders that were (re)inserted
	root.querySelectorAll(`slot[name^="${PLACEHOLDER_PREFIX}"]`).forEach((slot) => {
		const projectedIframe = projectedIframeByPlaceholder.get(slot as HTMLSlotElement);
		if (projectedIframe) fragmentIframes.active.add(projectedIframe);
	});

	for (const projectedIframe of fragmentIframes.active) {
		const { iframe, placeholder } = projectedIframe;
		const placeholderInFragment = unpatched.getRootNode.call(placeholder) === root;

		if (projectedIframe.home && iframe.parentNode !== projectedIframe.home) {
			// The fragment moved or removed the iframe itself. If it inserts it into its DOM again, it gets a new placeholder.
			forget(projectedIframe);
			if (iframe.slot === placeholder.name) iframe.removeAttribute('slot');
			continue;
		}

		if (placeholderInFragment && !projectedIframe.home) {
			attach(projectedIframe, root);
		} else if (!placeholderInFragment) {
			detach(projectedIframe);
			fragmentIframes.active.delete(projectedIframe);
		}
	}
}

/**
 * Re-attaches the projected iframes after the fragment's host element moved, for example when a pierced fragment
 * is portaled into its `<web-fragment>`.
 */
function reattachProjectedIframes(root: ShadowRoot) {
	const fragmentIframes = fragmentIframesByRoot.get(root);
	if (!fragmentIframes) return;

	for (const projectedIframe of fragmentIframes.active) {
		if (!projectedIframe.home) continue;
		if (findHome(root) === projectedIframe.home) continue;
		projectedIframe.relaySlots.forEach((slot) => slot.remove());
		projectedIframe.relaySlots = [];
		attach(projectedIframe, root as ReframedShadowRoot, true);
	}
}

/**
 * Detaches all projected iframes of a fragment that is being destroyed.
 */
function destroyProjectedIframes(root: ShadowRoot) {
	const fragmentIframes = fragmentIframesByRoot.get(root);
	if (!fragmentIframes) return;

	fragmentIframes.observer.disconnect();
	fragmentIframes.active.forEach((projectedIframe) => detach(projectedIframe));
	fragmentIframesByRoot.delete(root);
	activeFragmentIframes.delete(fragmentIframes);
	rootsWithNestedIframes.delete(root);
}

/** Returns the closest shadow-including ancestor of the fragment that's in the document tree (not in a shadow tree). */
function findHome(root: ShadowRoot): Element {
	let host = root.host;
	let hostRoot = unpatched.getRootNode.call(host);
	while (hostRoot instanceof ShadowRoot) {
		host = hostRoot.host;
		hostRoot = unpatched.getRootNode.call(host);
	}
	return host;
}

/**
 * Appends the iframe to its light DOM home and relays it to its placeholder.
 *
 * @param keepState move the iframe with `moveBefore()` where supported, so that it doesn't reload. Use it only to move
 * an iframe that's already in the document tree, see projectExistingIframes().
 */
function attach(projectedIframe: ProjectedIframe, root: ShadowRoot, keepState = false) {
	const { iframe, placeholder } = projectedIframe;
	const slotName = placeholder.name;

	// relay the iframe through every shadow root between the fragment's shadow root and the document tree
	let host = root.host;
	let hostRoot = unpatched.getRootNode.call(host);
	while (hostRoot instanceof ShadowRoot) {
		const relaySlot = document.createElement('slot');
		relaySlot.name = slotName;
		relaySlot.slot = slotName;
		unpatched.appendChild.call(host, relaySlot);
		projectedIframe.relaySlots.push(relaySlot);

		host = hostRoot.host;
		hostRoot = unpatched.getRootNode.call(host);
	}

	iframe.slot = slotName;
	const home = host as Element & { moveBefore?: (node: Node, child: Node | null) => void };
	if (keepState && iframe.isConnected && home.moveBefore) {
		try {
			home.moveBefore(iframe, null);
		} catch {
			unpatched.appendChild.call(home, iframe);
		}
	} else {
		unpatched.appendChild.call(home, iframe);
	}
	projectedIframe.home = home;
	exposeByName(projectedIframe, root);
}

/**
 * Lets the fragment look the iframe up by name, as `window[name]` or `window.frames[name]`, like it could if the iframe
 * were its own child frame. Code that creates an iframe often messages it this way, for example Stripe.js.
 *
 * The lookup returns a stand-in for the iframe's window whose `postMessage()` is called from the main window. The
 * browser sets `event.source` of a message to the window of the calling code, and iframes often accept only messages
 * whose `event.source` is their `window.parent`, which is now the main window, not the fragment's window. Everything
 * else on the stand-in is the iframe's window. `iframe.contentWindow` still returns the iframe's window itself.
 */
function exposeByName(projectedIframe: ProjectedIframe, root: ShadowRoot) {
	const name = projectedIframe.iframe.getAttribute('name');
	const fragmentWindow = getFragmentWindow(root);
	// like the browser's named access, never shadow a property of the window
	if (!name || !fragmentWindow || name in fragmentWindow) return;

	const { iframe } = projectedIframe;
	const getIframeWindow = () => {
		const iframeWindow = iframe.contentWindow;
		return iframeWindow && windowWithPostMessageFromMain(iframeWindow);
	};
	Object.defineProperty(fragmentWindow, name, {
		configurable: true,
		get: getIframeWindow,
		// like the browser's named access, the fragment can replace it with a property of its own
		set(value: unknown) {
			Object.defineProperty(fragmentWindow, name, { value, configurable: true, enumerable: true, writable: true });
		},
	});
	projectedIframe.exposedOn = fragmentWindow;
	projectedIframe.exposedGetter = getIframeWindow;
}

function hideName(projectedIframe: ProjectedIframe) {
	const fragmentWindow = projectedIframe.exposedOn;
	const name = projectedIframe.iframe.getAttribute('name');
	if (fragmentWindow && name) {
		try {
			const isExposed = Object.getOwnPropertyDescriptor(fragmentWindow, name)?.get === projectedIframe.exposedGetter;
			if (isExposed) Reflect.deleteProperty(fragmentWindow, name);
		} catch {
			// the fragment's window is gone
		}
	}
	projectedIframe.exposedOn = null;
}

const windowsWithPostMessageFromMain = new WeakMap<Window, Window>();

/**
 * Returns a stand-in for a window, whose `postMessage()` runs in the main window's JS context, see exposeByName().
 */
function windowWithPostMessageFromMain(targetWindow: Window): Window {
	let standIn = windowsWithPostMessageFromMain.get(targetWindow);
	if (!standIn) {
		// This function belongs to the main window's realm, so calls through it are sent by the main window.
		const postMessage = function postMessage(...args: Parameters<Window['postMessage']>) {
			// Don't `return` the call: WebKit runs a strict-mode call in tail position as a proper tail call, which drops
			// this function from the stack and makes the fragment's code the sender again.
			(targetWindow.postMessage as (...args: unknown[]) => void)(...args);
		};
		standIn = new Proxy(targetWindow, {
			get(target, property) {
				if (property === 'postMessage') return postMessage;
				const value = (target as any)[property];
				// call the window's own methods (e.g. focus, close) on the window, not the proxy
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
		windowsWithPostMessageFromMain.set(targetWindow, standIn);
	}
	return standIn;
}

function detach(projectedIframe: ProjectedIframe, removeIframe = true) {
	hideName(projectedIframe);
	projectedIframe.relaySlots.forEach((slot) => slot.remove());
	projectedIframe.relaySlots = [];
	if (removeIframe && projectedIframe.home && projectedIframe.iframe.parentNode === projectedIframe.home) {
		projectedIframe.iframe.remove();
	}
	projectedIframe.home = null;
}

/**
 * Turns on the handling of named iframes for a fragment that opted in with `exportNamedIframes`.
 *
 * This module is loaded on demand, only for such fragments, after the main window's DOM methods were patched.
 */
export function createNestedIframes(
	root: ReframedShadowRoot,
	context: {
		unpatchedNodeProto: UnpatchedNodeProto;
		getFragmentWindow: (root: ShadowRoot) => Window | null | undefined;
	},
): NestedIframes {
	unpatched = context.unpatchedNodeProto;
	getFragmentWindow = context.getFragmentWindow;
	patchReferenceNodeMethods();
	return {
		prepare: (node) => prepareNestedIframes(node, root),
		flush: () => flushNestedIframes(root),
		projectExisting: () => projectExistingIframes(root),
		reattach: () => reattachProjectedIframes(root),
		destroy: () => destroyProjectedIframes(root),
	};
}

/**
 * Returns the placeholder of a projected iframe if it is a child of `parent`, so that DOM methods that the fragment
 * calls with the iframe as a reference node act on the placeholder that stands in for it.
 */
function placeholderInParent(node: Node | null, parent: Node): HTMLSlotElement | undefined {
	if (node?.nodeName !== 'IFRAME') return undefined;
	const placeholder = projectedIframeByIframe.get(node as HTMLIFrameElement)?.placeholder;
	return placeholder && placeholder.parentNode === parent && node.parentNode !== parent ? placeholder : undefined;
}

function syncRootOf(node: Node) {
	const root = unpatched.getRootNode.call(node) as ReframedShadowRoot;
	if (rootsWithNestedIframes.has(root)) syncProjectedIframes(root);
}

let referenceNodeMethodsPatched = false;

/**
 * The fragment keeps its reference to a projected iframe, but the iframe's parent is now the light DOM host, and the
 * placeholder took its place. Frameworks pass the iframe to `insertBefore()`, `removeChild()` and `replaceChild()` of
 * the parent they inserted it into, which would throw a NotFoundError, so these methods use the placeholder instead.
 */
function patchReferenceNodeMethods() {
	if (referenceNodeMethodsPatched) return;
	referenceNodeMethodsPatched = true;

	const { insertBefore, removeChild, replaceChild } = Node.prototype;

	Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, child: Node | null): T {
		return insertBefore.call(this, node, placeholderInParent(child, this) ?? child) as T;
	};

	Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
		const placeholder = placeholderInParent(child, this);
		if (!placeholder) return removeChild.call(this, child) as T;
		removeChild.call(this, placeholder);
		syncRootOf(this);
		return child;
	};

	Node.prototype.replaceChild = function <T extends Node>(this: Node, node: Node, child: T): T {
		const placeholder = placeholderInParent(child, this);
		if (!placeholder) return replaceChild.call(this, node, child) as T;
		replaceChild.call(this, node, placeholder);
		syncRootOf(this);
		return child;
	};
}
