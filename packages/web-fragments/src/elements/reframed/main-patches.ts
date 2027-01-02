import { imitate } from './realm-patches';
import { type NestedIframes, ReframedShadowRoot, reframedMetadataSymbol } from './reframed';
import type { FragmentDocument } from './fragment-document';
import { DESTROYED_FRAGMENT, reframedDomInsertion } from './script-execution';

export function initializeMainContext() {
	if (!(reframedInitializedSymbol in window)) {
		Object.assign(window, { [reframedInitializedSymbol]: true });
		monkeyPatchDOMInsertionMethods();
		monkeyPatchMiscNodeMethods();
		monkeyPatchEventListenerMethods();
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
 *
 * Each fragment gets functions of its own that call the main window's. Libraries mark a function that they already
 * wrapped with a property, and one fragment's mark must not be on the function of the app shell or of another fragment.
 */
export function initializeMainContextPatchesInFrame(iframeWindow: Window & typeof globalThis) {
	const copyMembers = (prototype: object, mainPrototype: object, members: readonly string[]) => {
		for (const member of members) {
			const { value, get, ...descriptor } = Object.getOwnPropertyDescriptor(mainPrototype, member)!;
			if (value) {
				const method = function (this: unknown, ...args: unknown[]) {
					return Reflect.apply(value, this, args);
				};
				Object.defineProperty(prototype, member, { ...descriptor, value: imitate(method, value) });
			} else {
				const getter = function (this: unknown) {
					return get!.call(this);
				};
				Object.defineProperty(prototype, member, { ...descriptor, get: imitate(getter, get!) });
			}
		}
	};
	copyMembers(iframeWindow.Node.prototype, Node.prototype, patchedNodeMembers);
	copyMembers(iframeWindow.Element.prototype, Element.prototype, patchedElementMembers);
	copyMembers(iframeWindow.CharacterData.prototype, CharacterData.prototype, patchedCharacterDataMembers);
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
		prototype[method] = imitate(function (this: Range, node: Node) {
			const { fragmentDocument, nestedIframes } = getFragmentInsertion(this.startContainer);
			reframedDomInsertion(
				[node],
				([nodeToInsert]) => unpatchedMethod.call(this, nodeToInsert as Node),
				fragmentDocument,
				this.startContainer,
				nestedIframes,
			);
		}, unpatchedMethod);
	}
}

/**
 * Makes the shadow roots that the fragment's code creates run the scripts that are inserted directly into them in the
 * fragment's realm.
 *
 * A shadow root is an object of the realm of its host. A custom element that the fragment defines is an object of the
 * iframe's realm, so its shadow root inherits these methods from the iframe's `DocumentFragment.prototype`, and the
 * host's prototype stays as it is. `appendChild()` and `insertBefore()` are methods of `Node.prototype`, which is
 * patched in both realms.
 */
export function patchDocumentFragmentInFrame(iframeWindow: Window & typeof globalThis) {
	const { prototype } = iframeWindow.DocumentFragment;
	for (const method of ['append', 'prepend', 'replaceChildren'] as const) {
		const unpatchedMethod = prototype[method];
		prototype[method] = imitate(function (this: DocumentFragment, ...nodes: (Node | string)[]) {
			// A document fragment that isn't a shadow root is never part of a fragment's DOM, and it's the usual receiver.
			if (!(this as ShadowRoot | undefined)?.host) return unpatchedMethod.apply(this, nodes);
			const { fragmentDocument, nestedIframes } = getFragmentInsertion(this);
			// and neither is the shadow root of a custom element that isn't attached to it
			if (!fragmentDocument) return unpatchedMethod.apply(this, nodes);
			reframedDomInsertion(
				nodes,
				(nodesToInsert) => unpatchedMethod.apply(this, nodesToInsert),
				fragmentDocument,
				this,
				nestedIframes,
			);
		}, unpatchedMethod);
	}
}

const reframedInitializedSymbol = Symbol('reframed:initialized');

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
	// Most nodes are in the app shell's document, which is recognized without reading a property of it, because that's
	// slow in Firefox.
	while (root !== document) {
		// first, because the root of most other nodes is the shadow root of a fragment
		const metadata = (root as ReframedShadowRoot)[reframedMetadataSymbol];
		if (metadata) return metadata;
		// Only a shadow root has a host to go on with, so no other root is asked for one. A document answers `host` with
		// its image, form or iframe of that name, a form that isn't attached with its control of that name, and an <a>
		// without a parent with a string. They are their own roots.
		if (root.nodeType !== DOCUMENT_FRAGMENT_NODE) return undefined;
		const { host } = root as ShadowRoot;
		// a document fragment that isn't a shadow root has no host, unless code set a property of that name on it
		if (!host) return undefined;
		let hostRoot;
		try {
			hostRoot = unpatchedNodeProto.getRootNode.call(host);
		} catch {
			// such a property isn't a node
			return undefined;
		}
		// such a property is a node inside of the document fragment itself
		if (hostRoot === root) return undefined;
		root = hostRoot;
	}
	return undefined;
}

const DOCUMENT_FRAGMENT_NODE = 11;

/**
 * Returns the iframe document associated with a fragment if the `node` passed is part of the fragment.
 *
 * The fragment's shadow root is the boundary between the fragment's DOM and the host's, and code of both interacts with
 * it. Its `ownerDocument` is the host's document, because we don't want to expose the iframe document to the host.
 *
 * The DOM of a fragment outlives its iframe: the app shell can keep a `<web-fragment>` that it removed, or remove the
 * iframe. The nodes then keep the document that they had. Code of the fragment that still runs would otherwise get the
 * app shell's document from them, and a script that it inserts into the head of that one runs in the host realm.
 */
function getIframeDocumentIfWithinReframedDom(node: Node) {
	if ((node as ReframedShadowRoot)[reframedMetadataSymbol]) return undefined;
	const metadata = getFragmentMetadata(node);
	// not part of a fragment
	if (!metadata) return undefined;
	// The document of a fragment that was destroyed before it was ready is undefined: nothing of the fragment ever ran.
	return metadata.iframe.contentDocument ?? metadata.fragmentDocument?.document;
}

type FragmentInsertion = {
	fragmentDocument: FragmentDocument | typeof DESTROYED_FRAGMENT | undefined;
	nestedIframes: NestedIframes | undefined;
};

const NOT_INTO_A_FRAGMENT: FragmentInsertion = { fragmentDocument: undefined, nestedIframes: undefined };
const INTO_A_DESTROYED_FRAGMENT: FragmentInsertion = { fragmentDocument: DESTROYED_FRAGMENT, nestedIframes: undefined };

/**
 * Returns what's needed to insert into the parent, if it's part of a fragment.
 *
 * There are three cases:
 * - The parent isn't part of a fragment, or the fragment isn't ready yet: `fragmentDocument` is undefined, and the
 *   browser inserts the nodes as they are.
 * - The parent is part of a fragment that has a document: `fragmentDocument` is that document.
 * - The parent is part of what a fragment left behind that was destroyed before it was ready: `fragmentDocument` is
 *   `DESTROYED_FRAGMENT`. Nothing can run the scripts that are inserted but the host realm, so they must not run at all.
 *
 * A fragment that was destroyed later, or whose iframe the app shell removed, keeps its document, which has no window
 * anymore. It's the second case: reframedDomInsertion() marks the scripts as started, like all scripts that it handles,
 * and their copies go to that document, where nothing runs them.
 */
function getFragmentInsertion(parent: Node): FragmentInsertion {
	const metadata = getFragmentMetadata(parent);
	if (!metadata) return NOT_INTO_A_FRAGMENT;
	const { fragmentDocument } = metadata;
	if (fragmentDocument) return { fragmentDocument, nestedIframes: metadata.nestedIframes };
	return metadata.iframe.contentDocument ? NOT_INTO_A_FRAGMENT : INTO_A_DESTROYED_FRAGMENT;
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
		if (!options) return realRoot;
		const root = _Node_getRootNode.call(this, options);
		// From a shadow root inside of a fragment, the composed root is the fragment's document too, and not the main one.
		return (root !== realRoot && getFragmentMetadata(realRoot)?.iframe.contentDocument) || root;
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
export function getListenerFragmentWindow(listener: unknown) {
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
