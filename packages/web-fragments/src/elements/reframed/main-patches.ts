import { type NestedIframes, ReframedShadowRoot, reframedMetadataSymbol } from './reframed';
import { reframedDomInsertion } from './script-execution';

export function initializeMainContext(patchHistory: boolean) {
	if (!(reframedInitializedSymbol in window)) {
		Object.assign(window, { [reframedInitializedSymbol]: true });
		monkeyPatchDOMInsertionMethods();
		monkeyPatchMiscNodeMethods();
		monkeyPatchEventListenerMethods();
	}

	if (patchHistory && !(reframedInitializedHistoryPatchSymbol in window)) {
		Object.assign(window, { [reframedInitializedHistoryPatchSymbol]: true });
		monkeyPatchHistoryAPI();
	}
}

/**
 * Node and Element members that reframed patches on the main window's prototypes.
 */
const patchedNodeMembers = ['appendChild', 'insertBefore', 'replaceChild', 'getRootNode', 'ownerDocument'] as const;
const patchedElementMembers = ['insertAdjacentElement', 'append', 'prepend', 'replaceChildren', 'replaceWith'] as const;

/**
 * Installs the main window's Node and Element patches on the prototypes of a fragment's iframe window too.
 *
 * Every node of a fragment lives in the main document, but its JS object isn't always created by the main window.
 * Chromium creates a node's JS object in the realm of the code that reaches the node first, for example in the iframe's
 * realm when the fragment's MutationObserver or IntersectionObserver callback reads a node that no script touched
 * before, or when an unused JS object was garbage collected and a new one is created later. Such an object inherits
 * from the iframe's Node.prototype, so without these patches its ownerDocument would be the main document, its
 * getRootNode() the shadow root, and inserting scripts through it would skip reframed's script execution.
 *
 * The patched members are generic: for nodes outside of a fragment (such as the iframe's own document) they behave
 * like the unpatched ones.
 */
export function initializeMainContextPatchesInFrame(iframeWindow: Window & typeof globalThis) {
	for (const member of patchedNodeMembers) {
		Object.defineProperty(
			iframeWindow.Node.prototype,
			member,
			Object.getOwnPropertyDescriptor(Node.prototype, member)!,
		);
	}
	for (const member of patchedElementMembers) {
		Object.defineProperty(
			iframeWindow.Element.prototype,
			member,
			Object.getOwnPropertyDescriptor(Element.prototype, member)!,
		);
	}
}

const reframedInitializedSymbol = Symbol('reframed:initialized');
const reframedInitializedHistoryPatchSymbol = Symbol('reframed:initializedHistoryPatch');

export const unpatchedNodeProto = {
	appendChild: Node.prototype.appendChild,
	insertBefore: Node.prototype.insertBefore,
	replaceChild: Node.prototype.replaceChild,
	getRootNode: Node.prototype.getRootNode,
};

const unpatchedElementProto = {
	after: Element.prototype.after,
	append: Element.prototype.append,
	prepend: Element.prototype.prepend,
	replaceChildren: Element.prototype.replaceChildren,
	replaceWith: Element.prototype.replaceWith,
	insertAdjacentElement: Element.prototype.insertAdjacentElement,
};

/**
 * Returns the iframe document associated with a fragment if the `node` passed is part of the fragment.
 *
 * The `includeShadowRoot` flag is useful because when `node` is the fragment's shadowroot, there are times when we want to consider it to be part of the fragment and other times when when we want it to be considered outside of the fragment's dom.
 *
 * Because the fragment's shadowroot is a boundary between the virtualized and non-virtualized DOM, it is being interacted with by both the code running in the iframe and the code running in the main frame. This is why we need to be able to treat it correctly in both contexts.
 *
 * Good example of shadowroot being considered to be part of the fragment is when we are appending a new child to the shadowroot, and we need to get hold of the iframe document so that we execute any scripts being appended in the iframe.
 *
 * On the other hand if a code executing in the main frame is checking `ownerDocument` of the shadowroot, we don't want to expose the iframe document.
 *
 * @param node
 * @param includeShadowRoot  If true, consider the shadow root node to be part of the fragment and return the iframe document, otherwise return undefined.
 * @returns
 */
function getIframeDocumentIfWithinReframedDom(node: Node, includeShadowRoot = true) {
	const root = unpatchedNodeProto.getRootNode.call(node) as ReframedShadowRoot;
	// if the node is a shadowroot then return nothing.
	if (root === node && !includeShadowRoot) {
		return undefined;
	}
	return root?.[reframedMetadataSymbol]?.iframe.contentDocument ?? undefined;
}

/**
 * Returns the named-iframe handling of the fragment that `node` is part of, if the fragment opted in to it.
 */
function getNestedIframes(node: Node): NestedIframes | undefined {
	return (unpatchedNodeProto.getRootNode.call(node) as ReframedShadowRoot)?.[reframedMetadataSymbol]?.nestedIframes;
}

function monkeyPatchDOMInsertionMethods() {
	Node.prototype.appendChild = function appendChild<T extends Node>(this: Node, childNode: T): T {
		const args = [...arguments] as [T, ...any[]];
		const doInsertTheNode = (replacement?: Node) =>
			unpatchedNodeProto.appendChild.apply(this, (replacement ? [replacement, ...args.slice(1)] : args) as any) as T;
		const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
		return reframedDomInsertion(
			childNode,
			doInsertTheNode,
			iframeDocument,
			this,
			iframeDocument && getNestedIframes(this),
		);
	};

	Node.prototype.insertBefore = function insertBefore<T extends Node>(this: Node, childNode: T): T {
		const args = [...arguments] as [T, ...any[]];
		const doInsertTheNode = (replacement?: Node) =>
			unpatchedNodeProto.insertBefore.apply(this, (replacement ? [replacement, ...args.slice(1)] : args) as any) as T;
		const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
		return reframedDomInsertion(
			childNode,
			doInsertTheNode,
			iframeDocument,
			this,
			iframeDocument && getNestedIframes(this),
		);
	};

	Node.prototype.replaceChild = function replaceChild<T extends Node>(this: Node, childNode: Node, oldChildNode: T): T {
		const doInsertTheNode = (replacement?: Node) =>
			unpatchedNodeProto.replaceChild.call(this, replacement ?? childNode, oldChildNode) as T;
		const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
		reframedDomInsertion(childNode, doInsertTheNode, iframeDocument, this, iframeDocument && getNestedIframes(this));
		return oldChildNode;
	};

	Element.prototype.insertAdjacentElement = function after<T extends Element>(
		this: Element,
		where: InsertPosition,
		element: T,
	): T | null {
		const doInsertTheNode = (replacement?: Node) =>
			unpatchedElementProto.insertAdjacentElement.call(this, where, (replacement as T) ?? element) as T;
		const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
		return reframedDomInsertion(
			element,
			doInsertTheNode,
			iframeDocument,
			undefined,
			iframeDocument && getNestedIframes(this),
		);
	} satisfies typeof Element.prototype.insertAdjacentElement;

	(['append', 'prepend', 'replaceChildren', 'replaceWith'] as const).forEach((elementInsertionMethod) => {
		Element.prototype[elementInsertionMethod] = function patchedElementInsertion(...nodes) {
			let insertionCountdown = nodes.length;
			const nodesToInsert = [...nodes];
			const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
			const nestedIframes = iframeDocument && getNestedIframes(this);

			nodes.forEach((node, index) => {
				if (typeof node === 'string') {
					console.warn(
						'reframed: string arguments to append/prepend/replaceChildren/replaceWith are not supported and could result in incorrect script execution. Inserted string: ',
						node,
					);
					node = document.createTextNode('');
				}
				// this method must be called `nodes.length` times before it actually executes
				// this way we defer the insertion until all nodes are preprocessed
				const doInsertTheNodes = (replacement?: Node) => {
					if (replacement) nodesToInsert[index] = replacement;
					if (--insertionCountdown === 0) {
						unpatchedElementProto[elementInsertionMethod].apply(this, nodesToInsert);
					}
				};
				// replaceWith() inserts into the parent of this element, the other methods into this element
				reframedDomInsertion(
					node,
					doInsertTheNodes,
					iframeDocument,
					elementInsertionMethod === 'replaceWith' ? (this.parentNode ?? undefined) : this,
					nestedIframes,
				);
			});
			// the nodes are inserted only once all of them are preprocessed, so attach their nested iframes only now
			nestedIframes?.flush();
		};
	});
}

function monkeyPatchMiscNodeMethods() {
	// https://developer.mozilla.org/en-US/docs/Web/API/Node/ownerDocument
	const _Node__ownerDocument = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')!.get!;
	Object.defineProperty(Node.prototype, 'ownerDocument', {
		configurable: true,
		enumerable: true,
		get() {
			const iframeDocument = getIframeDocumentIfWithinReframedDom(this, false);
			if (iframeDocument) {
				return iframeDocument;
			}
			return _Node__ownerDocument.call(this);
		},
	});

	// https://developer.mozilla.org/en-US/docs/Web/API/Node/getRootNode
	const _Node_getRootNode = Node.prototype.getRootNode;
	Node.prototype.getRootNode = function getRootNode(options) {
		const realRoot = _Node_getRootNode.call(this);
		const iframeDocument = getIframeDocumentIfWithinReframedDom(realRoot);
		if (iframeDocument) {
			return iframeDocument;
		}
		return !options ? realRoot : _Node_getRootNode.call(this, options);
	};
}

/**
 * Registers listeners on nodes of a fragment's DOM through the fragment's iframe realm.
 *
 * A fragment's DOM lives in the main document, so most of its nodes are main-realm objects whose addEventListener and
 * removeEventListener come from the main realm's EventTarget.prototype. But the fragment's zone.js patches the iframe
 * realm's EventTarget.prototype, so listeners registered through the main realm's methods run outside the fragment's
 * zones, and Angular doesn't run change detection after them (issue #272).
 *
 * The fragment's createElement() and createElementNS() give the elements they create own methods that use the iframe
 * realm (see iframe-patches.ts), which also works while those elements aren't attached to the fragment yet. This patch
 * covers every other node once it's in a fragment's DOM, such as the nodes of the fragment's server-rendered HTML that
 * Angular hydrates, and nodes created with innerHTML or cloneNode(). Listeners on nodes outside of fragments are
 * registered as before.
 */
function monkeyPatchEventListenerMethods() {
	const unpatchedAddEventListener = EventTarget.prototype.addEventListener;
	const unpatchedRemoveEventListener = EventTarget.prototype.removeEventListener;

	// The iframe window whose methods registered listeners on a target, so that they are removed the same way even if
	// the target moves in or out of a fragment in between. zone.js can only remove the listeners it added.
	const listenerRealms = new WeakMap<EventTarget, Window & typeof globalThis>();

	const getFragmentWindow = (target: EventTarget) =>
		target instanceof Node
			? (getIframeDocumentIfWithinReframedDom(target, false)?.defaultView as (Window & typeof globalThis) | null)
			: undefined;

	EventTarget.prototype.addEventListener = function addEventListener(
		this: EventTarget,
		...args: Parameters<EventTarget['addEventListener']>
	) {
		const fragmentWindow = getFragmentWindow(this);
		if (!fragmentWindow) {
			return unpatchedAddEventListener.apply(this, args);
		}
		listenerRealms.set(this, fragmentWindow);
		return fragmentWindow.EventTarget.prototype.addEventListener.apply(this, args);
	};

	EventTarget.prototype.removeEventListener = function removeEventListener(
		this: EventTarget,
		...args: Parameters<EventTarget['removeEventListener']>
	) {
		const fragmentWindow = listenerRealms.get(this) ?? getFragmentWindow(this);
		if (!fragmentWindow) {
			return unpatchedRemoveEventListener.apply(this, args);
		}
		return fragmentWindow.EventTarget.prototype.removeEventListener.apply(this, args);
	};
}

function monkeyPatchHistoryAPI() {
	/**
	 * window.location is read-only and non-configurable, so we can't patch it
	 *
	 * In a browsing context with one or more iframes, the history all frames contribute to
	 * is the joint history: https://www.w3.org/TR/2011/WD-html5-20110525/history.html#joint-session-history.
	 * This means that we need to be careful not to add duplicate entries to the
	 * history stack via pushState within the iframe as that would double the
	 * number of history entries that back/forward button would have to work through
	 *
	 * Therefore we do the following:
	 * - Store all the original history functions for both the iframe and the main window.
	 * - intercept all history.pushState history.replaceState calls and replay them in the main window
	 * - update the window.location within the iframe via history.replaceState
	 * - intercept window.addEventListener('popstate', ...) registration and forward it onto the main window
	 * - restore the main window history prototype when the iframe is removed
	 *
	 * Make sure we only patch main window history once
	 */

	const historyMethods: (keyof Omit<History, 'length'>)[] = ['pushState', 'replaceState', 'back', 'forward', 'go'];

	historyMethods.forEach((historyMethod) => {
		const originalFn = window.history[historyMethod];

		Object.defineProperty(window.history, historyMethod, {
			// TODO: come up with a better workaround that a no-op setter that doesn't break Qwik.
			// QwikCity tries to monkey-patch `pushState` and `replaceState` which results in a runtime error:
			//   TypeError: Cannot set property pushState of #<History> which only has a getter
			// https://github.com/QwikDev/qwik/blob/3c5e5a7614c3f64cbf89f1304dd59609053eddf0/packages/qwik-city/runtime/src/spa-init.ts#L127-L135
			set: () => {},
			get: () => {
				return function reframedHistoryGetter() {
					Reflect.apply(originalFn, window.history, arguments);
					window.dispatchEvent(new CustomEvent('reframed:navigate'));
				};
			},
			configurable: true,
		});
	});
}
