import { type NestedIframes, ReframedShadowRoot, reframedMetadataSymbol } from './reframed';
import type { FragmentDocument } from './fragment-document';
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
 * Node, Element and CharacterData members that reframed patches on the main window's prototypes.
 */
const patchedNodeMembers = ['appendChild', 'insertBefore', 'replaceChild', 'getRootNode', 'ownerDocument'] as const;
const patchedElementMembers = [
	'insertAdjacentElement',
	'append',
	'prepend',
	'replaceChildren',
	'replaceWith',
	'before',
	'after',
] as const;
const patchedCharacterDataMembers = ['replaceWith', 'before', 'after'] as const;

/**
 * Installs the main window's Node, Element and CharacterData patches on the prototypes of a fragment's iframe window too.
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
	for (const member of patchedCharacterDataMembers) {
		Object.defineProperty(
			iframeWindow.CharacterData.prototype,
			member,
			Object.getOwnPropertyDescriptor(CharacterData.prototype, member)!,
		);
	}
}

/**
 * Makes the ranges that the fragment's code creates run the scripts they insert in the fragment's realm.
 *
 * `document.createRange()` and `new Range()` return a range of the iframe's realm, so the host's prototype stays as it is.
 */
export function patchRangeInFrame(iframeWindow: Window & typeof globalThis) {
	const { prototype } = iframeWindow.Range;
	for (const method of ['insertNode', 'surroundContents'] as const) {
		const unpatchedMethod = prototype[method];
		prototype[method] = function (this: Range, node: Node) {
			const { fragmentDocument, nestedIframes } = getFragmentInsertion(this.startContainer);
			reframedDomInsertion(
				[node],
				([nodeToInsert]) => unpatchedMethod.call(this, nodeToInsert as Node),
				fragmentDocument,
				this.startContainer,
				nestedIframes,
			);
		};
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
	insertAdjacentElement: Element.prototype.insertAdjacentElement,
};

/**
 * Returns the metadata of the fragment that the node is part of, including nodes in shadow roots inside of the fragment.
 */
function getFragmentMetadata(node: Node) {
	let root = unpatchedNodeProto.getRootNode.call(node);
	while (true) {
		const metadata = (root as ReframedShadowRoot)[reframedMetadataSymbol];
		if (metadata) return metadata;
		const { host } = root as ShadowRoot;
		// The host of a document fragment is undefined. An <a> without a parent is its own root, and has a string as host.
		if (!host || typeof host !== 'object') return undefined;
		root = unpatchedNodeProto.getRootNode.call(host);
	}
}

/**
 * Returns the iframe document associated with a fragment if the `node` passed is part of the fragment.
 *
 * The fragment's shadow root is the boundary between the fragment's DOM and the host's, and code of both interacts with
 * it. Its `ownerDocument` is the host's document, because we don't want to expose the iframe document to the host.
 */
function getIframeDocumentIfWithinReframedDom(node: Node) {
	if ((node as ReframedShadowRoot)[reframedMetadataSymbol]) return undefined;
	return getFragmentMetadata(node)?.iframe.contentDocument ?? undefined;
}

type FragmentInsertion = {
	fragmentDocument: FragmentDocument | undefined;
	nestedIframes: NestedIframes | undefined;
};

/**
 * Returns what's needed to insert into the parent, if it's part of a fragment.
 */
function getFragmentInsertion(parent: Node): FragmentInsertion {
	const metadata = getFragmentMetadata(parent);
	return { fragmentDocument: metadata?.fragmentDocument, nestedIframes: metadata?.nestedIframes };
}

function monkeyPatchDOMInsertionMethods() {
	Node.prototype.appendChild = function appendChild<T extends Node>(this: Node, childNode: T): T {
		const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
		if (!fragmentDocument) return unpatchedNodeProto.appendChild.apply(this, arguments as any) as T;
		reframedDomInsertion(
			[childNode],
			([node]) => unpatchedNodeProto.appendChild.call(this, node as Node),
			fragmentDocument,
			this,
			nestedIframes,
		);
		return childNode;
	};

	Node.prototype.insertBefore = function insertBefore<T extends Node>(this: Node, childNode: T): T {
		const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
		if (!fragmentDocument) return unpatchedNodeProto.insertBefore.apply(this, arguments as any) as T;
		const args = [...arguments].slice(1);
		reframedDomInsertion(
			[childNode],
			([node]) => unpatchedNodeProto.insertBefore.apply(this, [node, ...args] as any),
			fragmentDocument,
			this,
			nestedIframes,
		);
		return childNode;
	};

	Node.prototype.replaceChild = function replaceChild<T extends Node>(this: Node, childNode: Node, oldChildNode: T): T {
		const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
		reframedDomInsertion(
			[childNode],
			([node]) => unpatchedNodeProto.replaceChild.call(this, node as Node, oldChildNode),
			fragmentDocument,
			this,
			nestedIframes,
		);
		return oldChildNode;
	};

	Element.prototype.insertAdjacentElement = function insertAdjacentElement<T extends Element>(
		this: Element,
		where: InsertPosition,
		element: T,
	): T | null {
		const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
		const insertedElement = reframedDomInsertion(
			[element],
			([node]) => unpatchedElementProto.insertAdjacentElement.call(this, where, node as T) as T | null,
			fragmentDocument,
			undefined,
			nestedIframes,
		);
		// like the native method, return the element the caller inserted, even if we inserted a placeholder instead
		return insertedElement && element;
	} satisfies typeof Element.prototype.insertAdjacentElement;

	// These methods insert any number of nodes in one call. before(), after() and replaceWith() insert into this node's
	// parent, which is in the same tree: the fragment's shadow root or one of its descendants.
	const insertsIntoParent: readonly string[] = ['replaceWith', 'before', 'after'];
	// Text and comment nodes have those three too, and frameworks such as Lit, Svelte and Solid insert next to comment anchors.
	(
		[
			[Element.prototype, ['append', 'prepend', 'replaceChildren', 'replaceWith', 'before', 'after']],
			[CharacterData.prototype, ['replaceWith', 'before', 'after']],
		] as const
	).forEach(([proto, methods]) => {
		methods.forEach((method) => {
			const unpatchedMethod = proto[method as keyof typeof proto] as (...nodes: (Node | string)[]) => void;
			Object.defineProperty(proto, method, {
				...Object.getOwnPropertyDescriptor(proto, method),
				value: function patchedMultiNodeInsertion(this: Node, ...nodes: (Node | string)[]) {
					const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
					reframedDomInsertion(
						nodes,
						(nodesToInsert) => unpatchedMethod.apply(this, nodesToInsert),
						fragmentDocument,
						insertsIntoParent.includes(method) ? this.parentNode : this,
						nestedIframes,
					);
				},
			});
		});
	});
}

function monkeyPatchMiscNodeMethods() {
	// https://developer.mozilla.org/en-US/docs/Web/API/Node/ownerDocument
	const _Node__ownerDocument = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')!.get!;
	Object.defineProperty(Node.prototype, 'ownerDocument', {
		configurable: true,
		enumerable: true,
		get() {
			const iframeDocument = getIframeDocumentIfWithinReframedDom(this);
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
		const iframeDocument = (realRoot as ReframedShadowRoot)[reframedMetadataSymbol]?.iframe.contentDocument;
		if (iframeDocument) {
			return iframeDocument;
		}
		return !options ? realRoot : _Node_getRootNode.call(this, options);
	};
}

/**
 * The fragments' iframe windows, by the Object.prototype of their realm.
 */
const fragmentWindows = new WeakMap<object, Window & typeof globalThis>();

/**
 * Makes the main window's addEventListener() and removeEventListener() recognize listeners that a fragment created.
 */
export function registerFragmentRealm(iframeWindow: Window & typeof globalThis) {
	fragmentWindows.set(iframeWindow.Object.prototype, iframeWindow);
}

/**
 * Returns the iframe window of the fragment whose code created the listener, or undefined for the host page's listeners.
 *
 * The prototype chain of a function, or of an object with a handleEvent() method, ends with the Object.prototype of the
 * realm it was created in.
 *
 * The listener can be a proxy, whose prototype can't be read once it's revoked, or whose prototype chain never ends. The
 * browser accepts such listeners, so they count as the host page's instead of making addEventListener() throw or hang.
 */
function getListenerFragmentWindow(listener: unknown) {
	if (typeof listener !== 'function' && (typeof listener !== 'object' || listener === null)) return undefined;
	let lastPrototype: object = listener;
	try {
		// far more prototypes than any real listener has
		for (let depth = 0; depth < 100; depth++) {
			const prototype: object | null = Object.getPrototypeOf(lastPrototype);
			if (!prototype) return fragmentWindows.get(lastPrototype);
			lastPrototype = prototype;
		}
	} catch {}
	return undefined;
}

/**
 * Registers the listeners that fragments add to main-realm objects through the fragment's iframe realm.
 *
 * A fragment's DOM lives in the main document, so most of its nodes are main-realm objects whose addEventListener and
 * removeEventListener come from the main realm's EventTarget.prototype. But the fragment's zone.js patches the iframe
 * realm's EventTarget.prototype, so listeners registered through the main realm's methods run outside the fragment's
 * zones, and Angular doesn't run change detection after them (issue #272).
 *
 * What decides is where the listener comes from, and not where its target is. So this covers any target, such as a node
 * that isn't attached to the fragment yet or is inside a nested shadow root, and the host page's own listeners are
 * registered as before, also on nodes inside a fragment. A listener's realm never changes, so it's removed the same way
 * it was added. That matters, because zone.js can only remove the listeners it added.
 *
 * The host page's scripts can replace these methods after this patch is installed. A host's zone.js that loads shortly
 * after the first fragment does, and registers a callback of its own instead of the listener. So the methods are
 * accessors: a replacement becomes the method that the host page's listeners go through, and the fragments' listeners
 * are still recognized first.
 */
function monkeyPatchEventListenerMethods() {
	for (const methodName of ['addEventListener', 'removeEventListener'] as const) {
		type EventListenerMethod = EventTarget[typeof methodName];

		// The methods returned by routeFragmentListeners()
		const routingMethods = new WeakSet<EventListenerMethod>();

		const routeFragmentListeners = (hostMethod: EventListenerMethod): EventListenerMethod => {
			// A script that restores the method it read before replacing it gets back exactly that method, instead of adding
			// another layer around it each time.
			if (routingMethods.has(hostMethod)) return hostMethod;

			const routingMethod = function (this: EventTarget, ...args: Parameters<EventListenerMethod>) {
				const fragmentWindow = getListenerFragmentWindow(args[1]);
				return fragmentWindow
					? // without a target, the iframe realm's method would use the iframe window
						fragmentWindow.EventTarget.prototype[methodName].apply(this ?? window, args)
					: hostMethod.apply(this, args);
			};
			// for stack traces
			Object.defineProperty(routingMethod, 'name', { value: methodName });
			routingMethods.add(routingMethod);
			return routingMethod;
		};

		// A script that wraps the method reads it first, and gets a function that keeps calling the host method from
		// before the replacement. So a wrapper never ends up calling itself.
		let method = routeFragmentListeners(EventTarget.prototype[methodName]);

		Object.defineProperty(EventTarget.prototype, methodName, {
			configurable: true,
			enumerable: true,
			get: () => method,
			set(this: EventTarget, value: EventListenerMethod) {
				if (this === EventTarget.prototype) {
					method = routeFragmentListeners(value);
				} else {
					// assigning to an object that inherits the method gives that object its own, like for a plain method
					Object.defineProperty(this, methodName, { configurable: true, enumerable: true, writable: true, value });
				}
			},
		});
	}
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
