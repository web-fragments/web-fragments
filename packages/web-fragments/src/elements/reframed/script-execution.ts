import type { FragmentDocument } from './fragment-document';
import {
	canRun,
	getScriptUrl,
	isElement,
	isEmptyScript,
	isHtmlElement,
	isScript,
	markScriptAsStarted,
	nativeAppendChild,
	nativeInsertBefore,
	nativeRemoveChild,
	updateScriptAttribute,
	updateScriptAttributes,
	updateScriptCopy,
} from './scripts';
import type { ScriptElement } from './scripts';
import type { NestedIframes } from './reframed';
import {
	compileEventHandlerAttributes,
	hasEventHandlerAttribute,
	patchBodyEventHandlers,
} from './event-handler-attributes';
import {
	isHeldBackNestedIframe,
	loadHeldBackNestedIframe,
	loadLateNestedIframes,
	nestedIframesReadyToLoad,
} from './held-back-nested-iframes';
import { isScriptBlockingStylesheet, isStylesheetLoading, stylesheetSettled } from './stylesheets';

/**
 * Stands for the document of a fragment that was destroyed before it got one, see getFragmentInsertion() in
 * main-patches.ts.
 */
export const DESTROYED_FRAGMENT = Symbol('web-fragments:destroyed');

/**
 * Handles an insertion of one or more nodes into a fragment's DOM by any of the DOM methods.
 *
 * The browser runs the scripts in the inserted nodes once all of the nodes are inserted, in document order. They must run
 * in the fragment's realm, so all of them are neutralized first, then the insertion runs exactly once, and then copies of
 * them run in the iframe. See SCRIPT-EXECUTION.md.
 *
 * @param nodes the inserted nodes; strings become text nodes and can't carry scripts
 * @param doInsertTheNodes performs the native insertion of the nodes it's called with
 * @param fragmentDocument the fragment that the parent belongs to, undefined outside of fragments, or
 * `DESTROYED_FRAGMENT` if the parent is part of the DOM of a fragment that was destroyed before it had a document
 * @param parentNode the node that the nodes are inserted into
 * @param nestedIframes the named-iframe handling of the fragment, if it opted in with exportNamedIframes
 */
export function reframedDomInsertion<T>(
	nodes: (Node | string)[],
	doInsertTheNodes: (nodesToInsert: (Node | string)[]) => T,
	fragmentDocument: FragmentDocument | typeof DESTROYED_FRAGMENT | undefined,
	parentNode?: Node | null,
	nestedIframes?: NestedIframes,
): T {
	if (!fragmentDocument) return doInsertTheNodes(nodes);
	if (fragmentDocument === DESTROYED_FRAGMENT) {
		keepScriptsFromRunning(nodes, parentNode);
		return doInsertTheNodes(nodes);
	}
	// Most insertions don't have anything to do with scripts, so they have to be fast.
	if (!nestedIframes && (parentNode as Element | undefined)?.localName !== 'script' && !nodes.some(needsHandling)) {
		return doInsertTheNodes(nodes);
	}

	// Named iframes are inserted as placeholders, see nested-iframes.ts
	const nodesToInsert = nestedIframes
		? nodes.map((node) => (isNode(node) && nestedIframes.prepare(node)?.replacement) || node)
		: nodes;

	const scripts: ScriptElement[] = [];
	const links: HTMLLinkElement[] = [];
	const documentElements: HTMLElement[] = [];
	for (const node of nodes) {
		if (!isNode(node) || (!isElement(node) && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE)) continue;
		if (isElement(node)) patchSpecialHtmlElement(node, fragmentDocument);
		if (isScript(node)) {
			scripts.push(node, ...[...node.querySelectorAll('script')].filter(isScript));
		} else if (isPreloadLink(node)) {
			links.push(node);
		} else if (isElement(node) && configuresDocument(node)) {
			documentElements.push(node);
		} else if (node.firstChild) {
			for (const element of (node as Element).querySelectorAll(HANDLED_ELEMENTS_SELECTOR)) {
				if (isScript(element)) scripts.push(element);
				else if (isPreloadLink(element)) links.push(element);
				else if (configuresDocument(element)) documentElements.push(element);
				else patchSpecialHtmlElement(element, fragmentDocument);
			}
		}
	}

	// Inserting text into a script that hasn't run yet can run it.
	const parentWatcher = parentNode && isScript(parentNode) ? watchedScripts.get(parentNode) : undefined;
	parentWatcher?.beforeChange();

	scripts.forEach((script) => prepareScript(script, fragmentDocument));
	// links stay inert in the fragment's DOM, as we currently don't have another way of keeping them inert
	links.forEach(setInertLinkRel);

	let returnValue: T;
	try {
		returnValue = doInsertTheNodes(nodesToInsert);
	} catch (error) {
		scripts.forEach(keepCloneable);
		throw error;
	}
	nestedIframes?.flush();

	documentElements.forEach((element) => fragmentDocument.applyToDocument(element));
	parentWatcher?.afterChange();
	// a script can clone, fill or activate the ones after it before it's their turn
	for (const script of scripts.slice(1)) {
		if (canRun(script) && !isEmptyScript(script)) keepCloneable(script);
		else if (script.isConnected && !handledScripts.has(script)) watchScript(script, fragmentDocument);
	}
	scripts.forEach((script) => runScript(script, fragmentDocument));
	links.forEach((link) => executeInertPreloadLink(link, fragmentDocument));
	return returnValue;
}

/**
 * Keeps the scripts in nodes that are about to be inserted into the DOM of a destroyed fragment from ever running.
 *
 * The realm of the fragment is gone, so the browser would run them in the host realm, where they would work on the app
 * shell's window and document. That also goes for the scripts that are connected only later, when the app shell inserts
 * a `<web-fragment>` again that it had removed.
 */
function keepScriptsFromRunning(nodes: (Node | string)[], parentNode?: Node | null) {
	for (const node of nodes) {
		if (!isNode(node)) continue;
		if (isScript(node)) {
			markScriptAsStarted(node);
		} else if (node.firstChild) {
			for (const element of (node as ParentNode).querySelectorAll('script')) {
				if (isScript(element)) markScriptAsStarted(element);
			}
		}
	}
	// Inserting text into a script that hasn't run yet runs it.
	if (parentNode && isScript(parentNode)) markScriptAsStarted(parentNode);
}

const HANDLED_ELEMENTS = new Set(['script', 'link', 'base', 'meta', 'wf-html', 'wf-head', 'wf-body']);
const HANDLED_ELEMENTS_SELECTOR = 'script,link[rel],base,meta,wf-html,wf-head,wf-body';

function needsHandling(node: Node | string): boolean {
	if (!isNode(node)) return false;
	return (
		HANDLED_ELEMENTS.has((node as Element).localName) ||
		(node.firstChild !== null && (node as ParentNode).querySelector(HANDLED_ELEMENTS_SELECTOR) !== null)
	);
}

function isNode(value: unknown): value is Node {
	return typeof value === 'object' && value !== null && 'nodeType' in value;
}

/**
 * Copies of the scripts that haven't run yet, which will run in the fragment's realm.
 */
const copies = new WeakMap<ScriptElement, ScriptElement>();

/**
 * Scripts that ran, or that the parser of the fragment's html takes care of.
 */
const handledScripts = new WeakSet<ScriptElement>();

/**
 * Tells that a script is run by someone else, so inserting it doesn't run it.
 */
export function markScriptAsHandled(script: ScriptElement) {
	handledScripts.add(script);
	if (copies.delete(script)) Reflect.deleteProperty(script, 'cloneNode');
}

/**
 * Lets the fragment's code clone a script that hasn't run yet. We marked the script as already started, and the browser
 * would copy that mark to the clone.
 */
function keepCloneable(script: ScriptElement) {
	const copy = copies.get(script);
	if (!copy) return;
	// this has no effect if the fragment's code locked the script
	Reflect.defineProperty(script, 'cloneNode', {
		configurable: true,
		writable: true,
		value(deep?: boolean) {
			const clone = document.importNode(copy, false);
			for (const { name } of [...clone.attributes]) clone.removeAttribute(name);
			for (const attribute of script.attributes) clone.setAttributeNode(attribute.cloneNode() as Attr);
			if (script.nonce) clone.nonce = script.nonce;
			if (deep) script.childNodes.forEach((child) => nativeAppendChild.call(clone, child.cloneNode(true)));
			return clone;
		},
	});
}

/**
 * Prepares a script that is about to become part of a fragment's DOM.
 *
 * The script itself stays in the fragment's DOM, where it must never run in the host's realm: it is marked as already
 * started, as the browser does with scripts it has run, so neither this insertion nor any later one (moving the
 * fragment, or the host moving the `<web-fragment>`) runs it there. If the insertion throws, the copy is kept for when
 * the script is inserted again.
 *
 * Data blocks are never marked, exactly as the browser never marks them: a data block whose type is changed to
 * JavaScript runs when it's re-inserted or cloned, which consent managers and lazy loaders rely on. The cost is that a
 * data block whose type is changed in place, and that the host page then moves without going through the patches
 * (by moving the `<web-fragment>`), runs in the host's realm, as it would outside of a fragment.
 */
export function prepareScript(script: ScriptElement, fragmentDocument: FragmentDocument) {
	if (handledScripts.has(script) || copies.has(script) || !canRun(script)) return;

	// The copy must be made before the script is marked as started, because cloning copies that flag. For the same
	// reason, a script the browser has already marked as started produces a copy that doesn't run: scripts parsed by
	// innerHTML, insertAdjacentHTML() or outerHTML never run, exactly as they wouldn't outside of a fragment.
	copies.set(script, fragmentDocument.document.importNode(script, false));
	markScriptAsStarted(script);
}

/**
 * Runs a copy of an inserted script in the fragment's realm, unless it already ran, or can't run yet.
 */
export function runScript(script: ScriptElement, fragmentDocument: FragmentDocument) {
	if (handledScripts.has(script) || !script.isConnected) {
		// A script that ran before this one can have removed it. It then runs when it's inserted again.
		return;
	}
	if (getNativeOwnerDocument.call(script) !== document) {
		// A script that ran before this one has moved it to a document where it can't run, so it never will.
		if (copies.has(script)) markScriptAsHandled(script);
		return;
	}
	if (!canRun(script) || isEmptyScript(script)) {
		watchScript(script, fragmentDocument);
		return;
	}

	watchedScripts.get(script)?.stop();
	// a data block could have become a script since it was inserted
	prepareScript(script, fragmentDocument);
	const copy = copies.get(script)!;
	markScriptAsHandled(script);
	compileEventHandlerAttributes(script, fragmentDocument);
	// it could have changed since it was copied
	updateScriptCopy(copy, script);
	fragmentDocument.runInsertedScript(script, copy);
}

type ScriptWatcher = {
	/** Must be called right before and after a change that could run the script. */
	beforeChange(): void;
	afterChange(): void;
	/** Connects the copy again after the script was removed and inserted again. */
	reconnect(): void;
	stop(): void;
};

/**
 * Connected scripts that haven't run, because they have no content or are data blocks.
 */
const watchedScripts = new WeakMap<ScriptElement, ScriptWatcher>();

/** The members with which code usually changes whether a script can run. */
const watchedProperties = ['src', 'type', 'text', 'textContent', 'innerHTML', 'innerText'] as const;
const watchedMethods = [
	'setAttribute',
	'setAttributeNS',
	'setAttributeNode',
	'removeAttribute',
	'toggleAttribute',
	'insertAdjacentHTML',
	'insertAdjacentText',
] as const;

/**
 * Lets the browser run a connected script that has no content, or that is a data block, once code changes that.
 *
 * A copy of the script is connected in the iframe, and every change to the script is repeated on the copy. So the browser
 * decides which change runs it, which differs between browsers. Data blocks are copied only when they get the type of a
 * script, as they usually never do, and can be large.
 *
 * The members above are only overridden on this one script, so that it runs right when it does outside of a fragment. Any
 * other change is noticed in a microtask.
 */
function watchScript(script: ScriptElement, fragmentDocument: FragmentDocument) {
	const existingWatcher = watchedScripts.get(script);
	if (existingWatcher) {
		existingWatcher.reconnect();
		return;
	}

	let copy: ScriptElement | undefined;
	const childCopies = new WeakMap<Node, Node>();

	const connectCopy = () => {
		prepareScript(script, fragmentDocument);
		// marking the script as started has changed it for a moment
		observer.takeRecords();
		copy = copies.get(script)!;
		keepCloneable(script);
		compileEventHandlerAttributes(script, fragmentDocument);
		if (isEmptyScript(script)) {
			updateScriptAttributes(copy, script);
			updateChildren();
			insertCopy();
		} else {
			// The browser doesn't run a data block when its type changes, but only at the next change.
			updateScriptAttributes(copy, script);
			copy.setAttribute('type', 'inert');
			updateChildren();
			insertCopy();
			updateScriptAttribute(copy, script, 'type', null);
		}
	};
	const insertCopy = () => fragmentDocument.runInsertedScript(script, copy!);

	/** Repeats changes of the script's children in a single step, as the browser runs a script as soon as it has text. */
	const updateChildren = () => {
		const children = [...script.childNodes].map((child) => {
			let childCopy = childCopies.get(child);
			if (!childCopy) {
				// other children aren't part of the code, but could be scripts
				childCopy = child.nodeType === Node.ELEMENT_NODE ? new Comment() : child.cloneNode();
				childCopies.set(child, childCopy);
			}
			return childCopy as ChildNode;
		});
		for (const child of [...copy!.childNodes]) if (!children.includes(child)) nativeRemoveChild.call(copy, child);

		let added: DocumentFragment | undefined;
		for (const child of [...children, null]) {
			if (child && child.parentNode !== copy) {
				nativeAppendChild.call((added ??= document.createDocumentFragment()), child);
			} else if (added) {
				const nodes = added;
				added = undefined;
				fragmentDocument.runInsertedScript(script, copy!, () => void nativeInsertBefore.call(copy, nodes, child));
			}
		}
	};

	const repeatChanges = (changes: MutationRecord[]) => {
		if (!changes.length) return;
		if (!copy) {
			if (!canRun(script)) return;
			const typeChange = changes.findIndex(
				({ attributeName }) => attributeName === 'type' || attributeName === 'language',
			);
			const isTrigger = ({ type, attributeName }: MutationRecord) =>
				type !== 'attributes' || attributeName === 'src' || attributeName === 'href';
			if (script.isConnected && !isEmptyScript(script) && changes.slice(typeChange + 1).some(isTrigger)) {
				runScript(script, fragmentDocument);
			} else {
				connectCopy();
			}
			return;
		}

		// it runs when it's inserted again
		if (!script.isConnected) nativeRemove.call(copy);
		compileEventHandlerAttributes(script, fragmentDocument);
		for (const { type, target, attributeName, attributeNamespace } of changes) {
			if (type === 'characterData') {
				const textCopy = childCopies.get(target) as Text | undefined;
				if (textCopy) textCopy.data = (target as Text).data;
			} else if (type === 'attributes' && target === script) {
				const prefix = attributeNamespace && script.getAttributeNodeNS(attributeNamespace, attributeName!)?.prefix;
				updateScriptAttribute(copy, script, prefix ? `${prefix}:${attributeName}` : attributeName!, attributeNamespace);
			}
		}
		if (changes.some(({ type, target }) => type === 'childList' && target === script)) updateChildren();
	};

	const observer = new MutationObserver(repeatChanges);
	observer.observe(script, { attributes: true, characterData: true, childList: true, subtree: true });

	const repeatPendingChanges = () => repeatChanges(observer.takeRecords());
	const change = <T>(doChange: () => T): T => {
		repeatPendingChanges();
		const returnValue = doChange();
		repeatPendingChanges();
		return returnValue;
	};
	// The fragment's code can have defined some of them on the script itself, as consent managers do, or have locked the
	// script. Those stay as they are, and the observer notices the changes that they make.
	const watchers = new Map<string, unknown>();
	for (const member of [...watchedProperties, ...watchedMethods]) {
		if (Object.hasOwn(script, member) || !Object.isExtensible(script)) continue;
		const descriptor = getInheritedDescriptor(script, member);
		const key = descriptor && 'value' in descriptor ? 'value' : 'set';
		const original: unknown = descriptor?.[key];
		if (typeof original !== 'function') continue;
		const watcher = (...args: unknown[]) => change(() => original.apply(script, args) as unknown);
		Object.defineProperty(script, member, { ...descriptor, configurable: true, [key]: watcher });
		watchers.set(member, watcher);
	}

	watchedScripts.set(script, {
		beforeChange: repeatPendingChanges,
		afterChange: repeatPendingChanges,
		reconnect() {
			repeatPendingChanges();
			if (copy && !copy.isConnected) insertCopy();
		},
		stop() {
			observer.disconnect();
			for (const [member, watcher] of watchers) {
				// the fragment's code can have replaced it meanwhile
				const descriptor = Object.getOwnPropertyDescriptor(script, member);
				if ((descriptor?.value ?? descriptor?.set) === watcher) Reflect.deleteProperty(script, member);
			}
			watchedScripts.delete(script);
			if (copy) nativeRemove.call(copy);
		},
	});
	if (canRun(script)) connectCopy();
}

/** Registers a script without any content that is part of the fragment's html. */
export function handleEmptyParserScript(script: ScriptElement, fragmentDocument: FragmentDocument) {
	handledScripts.delete(script);
	// The script is marked as started already, so copying it would result in a script that doesn't run.
	const { document, window } = fragmentDocument;
	const { createElementNS } = window.Document.prototype;
	copies.set(script, createElementNS.call(document, script.namespaceURI, script.localName) as unknown as ScriptElement);
	runScript(script, fragmentDocument);
}

function getInheritedDescriptor(object: object, property: string): PropertyDescriptor | undefined {
	for (let prototype = Object.getPrototypeOf(object); prototype; prototype = Object.getPrototypeOf(prototype)) {
		const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
		if (descriptor) return descriptor;
	}
	return undefined;
}

const getNativeOwnerDocument = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')!.get!;

/**
 * Checks for an element that changes the base url or a policy of the document that it's in.
 */
function configuresDocument(element: Element): element is HTMLElement {
	if (isHtmlElement(element, 'base')) return element.hasAttribute('href');
	return (
		isHtmlElement(element, 'meta') &&
		(element.getAttribute('http-equiv')?.toLowerCase() === 'content-security-policy' ||
			element.getAttribute('name')?.toLowerCase() === 'referrer')
	);
}

/**
 * Prepares an element of the fragment's html.
 *
 * @param isNew whether the fragment's code can't have seen the element yet
 */
export function prepareParsedElement(element: Element, fragmentDocument: FragmentDocument, isNew: boolean) {
	compileEventHandlerAttributes(element, fragmentDocument, isNew);
	if (configuresDocument(element)) fragmentDocument.applyToDocument(element);
}

const nativeRemove = Element.prototype.remove;
const nativeReplaceWith = Element.prototype.replaceWith;

const executedLinks = new WeakSet<HTMLLinkElement>();

/**
 * Checks for a link that preloads something that the iframe's document uses. Preloads of what the fragment's DOM shows,
 * such as styles, images and fonts, must load in the main document, because browsers don't share them.
 */
function isPreloadLink(node: Node): node is HTMLLinkElement {
	if (!isHtmlElement(node, 'link')) return false;
	const relations = (node as HTMLLinkElement).rel.toLowerCase().split(/\s+/);
	if (relations.includes('preload')) return !isPreloadForMainDocument(node.getAttribute('as'));
	return relations.includes('prefetch') || relations.includes('modulepreload');
}

/** Whether a `<link rel=preload>` with this `as` attribute loads something for the fragment's DOM. */
export function isPreloadForMainDocument(as: string | null): boolean {
	return ['font', 'image', 'style', 'track'].includes(as?.toLowerCase() ?? '');
}

export function executeInertPreloadLink(inertLink: HTMLLinkElement, fragmentDocument: FragmentDocument) {
	// If the inert link has already been evaluated but later re-added to the DOM via any DOM insertion method
	// (i.e insertBefore() and appendChild()), do not evaluate the link again.
	if (executedLinks.has(inertLink)) return;
	if (!inertLink.href) {
		// it loads once it gets a url
		const observer = new MutationObserver(() => {
			if (!inertLink.href) return;
			observer.disconnect();
			executeInertPreloadLink(inertLink, fragmentDocument);
		});
		observer.observe(inertLink, { attributes: true, attributeFilter: ['href'] });
		return;
	}
	executedLinks.add(inertLink);

	const link = fragmentDocument.document.importNode(inertLink, true);
	link.removeAttribute('id');
	link.removeAttribute('onload');
	link.removeAttribute('onerror');
	if (inertLink.nonce) link.nonce = inertLink.nonce;
	restoreLinkRel(link);
	compileEventHandlerAttributes(inertLink, fragmentDocument);
	if (!Object.hasOwn(inertLink, 'rel')) hideInertRel(inertLink, link.rel);
	// the fragment document dispatches the load and error events of the copy on the inert link
	fragmentDocument.insertCopy(inertLink, link);
}

/**
 * Neutralizes the original link, so that it doesn't result in a duplicate network call
 *
 * TODO: This neutralization method cause hydration errors.
 *       Is it possible to make the link inert without exposing that information to the application?
 */
function setInertLinkRel(link: HTMLLinkElement) {
	const { rel } = link;
	if (rel.includes('inert-')) return;
	link.rel = rel.trim().replace(/(^|\s)(preload|prefetch|modulepreload)(?=\s|$)/gi, '$1inert-$2');
	hideInertRel(link, rel);
}

/** Lets code that reads the property see the original value. The attribute and selectors still show the inert one. */
function hideInertRel(link: HTMLLinkElement, rel: string) {
	const { set } = getInheritedDescriptor(link, 'rel')!;
	Object.defineProperty(link, 'rel', {
		configurable: true,
		get: () => rel,
		set(value) {
			Reflect.deleteProperty(link, 'rel');
			set!.call(link, value);
		},
	});
}

/**
 * Reverses the `setInertLinkRel` operation.
 */
function restoreLinkRel(link: HTMLLinkElement) {
	const rel = link.getAttribute('rel');
	if (rel?.includes('inert-')) link.setAttribute('rel', rel.replace(/(^|\s)inert-/g, '$1'));
}

/**
 * Runs the scripts of a pierced fragment, which the browser's parser has inserted into the fragment's DOM without
 * running them, in the order in which it would have run them.
 *
 * @param onFound called once the scripts are found, and before the first one runs
 * @returns a promise that resolves once the first script that the parser waits for starts to load (or all scripts ran),
 * to an object with a promise that resolves once all of them ran
 */
export async function executeScriptsInPiercedFragment(
	root: ShadowRoot,
	fragmentDocument: FragmentDocument,
	onFound?: () => void,
): Promise<{ scriptsRun: Promise<void> }> {
	const elements = findElements(root);
	onFound?.();

	// Prepare all the scripts before the first one runs, so that the fragment's code can't observe it. This also keeps
	// the scripts that wait for their turn from running in the host's realm when the fragment is portaled meanwhile.
	const scripts = new Set<ScriptElement>();
	const placeholders = new Map<Element, Element>();
	const ancestors = new Map<Element, Node[]>();
	for (const element of elements) {
		if (element.localName === 'script') restoreScriptType(element);
		if (isScript(element)) {
			ancestors.set(element, getAncestors(element));
			// The parser wouldn't have inserted this script yet when the ones before it run. Scripts can observe that: some
			// look for the last script of the document to find themselves, and those of cookie consent tools block the scripts
			// that are inserted after them. Something has to keep its place, so that nothing moves.
			if (scripts.size) {
				const placeholder = document.createElement('wf-script');
				placeholder.hidden = true;
				nativeReplaceWith.call(element, placeholder);
				placeholders.set(element, placeholder);
			}
			if (!canRun(element)) continue;
			markScriptAsStarted(element);
			if (!isEmptyScript(element)) {
				// scripts created by the parser aren't async on their own, unless they are empty
				if (!element.hasAttribute('async')) (element as HTMLScriptElement).async = false;
				markScriptAsHandled(element);
			}
			scripts.add(element);
		} else if (isHtmlElement(element, 'link')) {
			const link = element as HTMLLinkElement;
			if (link.rel.includes('inert-') && isPreloadForMainDocument(link.getAttribute('as'))) restoreLinkRel(link);
		} else {
			patchSpecialHtmlElement(element, fragmentDocument);
		}
	}

	const loadNestedIframe = (iframe: HTMLIFrameElement) => {
		loadHeldBackNestedIframe(iframe, root);
		// its onload attribute was held back too
		compileEventHandlerAttributes(iframe, fragmentDocument);
	};

	const parserWaits = Promise.withResolvers<void>();
	const scriptsRun = (async () => {
		const preloader = fragmentDocument.createPreloader();
		let preloaded = false;
		let isNew = true;
		let previousScript: Element | undefined;
		const stylesheets = elements.filter(isScriptBlockingStylesheet);
		const waitForStylesheets = async (isBlocking: (stylesheet: Element) => boolean) => {
			const loading = stylesheets.filter((stylesheet) => isBlocking(stylesheet) && isStylesheetLoading(stylesheet));
			if (!loading.length) return;
			parserWaits.resolve();
			await Promise.all(loading.map((stylesheet) => stylesheetSettled(stylesheet)));
		};
		for (const [index, element] of elements.entries()) {
			if (!isScript(element)) {
				prepareParsedElement(element, fragmentDocument, isNew);
				if (isHeldBackNestedIframe(element)) {
					await nestedIframesReadyToLoad();
					loadNestedIframe(element);
					continue;
				}
				if (isHtmlElement(element, 'link') && element.getAttribute('rel')?.includes('inert-')) {
					executeInertPreloadLink(element as HTMLLinkElement, fragmentDocument);
				}
				continue;
			}
			const placeholder = placeholders.get(element);
			if (placeholder) {
				restoreRemovedElement(placeholder, ancestors.get(element)!, ancestors.get(previousScript!)!);
				nativeReplaceWith.call(placeholder, element);
				// mutation observers can change or remove the script before it runs
				await Promise.resolve();
			}
			previousScript = element;
			// the scripts before it could have removed what it's in too
			if (!element.isConnected) continue;
			if (!canRun(element)) {
				runScript(element, fragmentDocument);
				continue;
			}
			if (isEmptyScript(element)) {
				handleEmptyParserScript(element, fragmentDocument);
				continue;
			}
			if (stylesheets.length) {
				await waitForStylesheets((stylesheet) => elements.indexOf(stylesheet) < index);
				if (!element.isConnected) continue;
			}
			compileEventHandlerAttributes(element, fragmentDocument);
			isNew = false;
			const run = fragmentDocument.runExistingScript(element);
			if (!preloaded && getScriptUrl(element) !== null) {
				preloaded = true;
				parserWaits.resolve();
				elements.slice(index + 1).forEach((laterElement) => {
					if (isScript(laterElement)) preloader.preload(laterElement);
				});
			}
			await run;
			if (fragmentDocument.isReplaced) return;
		}
		loadLateNestedIframes(root, loadNestedIframe);
		if (fragmentDocument.hasDeferredScripts) await waitForStylesheets(() => true);
	})();
	await Promise.race([scriptsRun, parserWaits.promise]);
	return { scriptsRun };
}

function getAncestors(node: Node): Node[] {
	const ancestors: Node[] = [];
	for (let parent = node.parentNode; parent; parent = parent.parentNode) ancestors.push(parent);
	return ancestors;
}

/**
 * Puts back what a script removed that the parser wouldn't have inserted yet, for example because it cleared the element
 * that it's in. The parser goes on inserting into that element.
 */
function restoreRemovedElement(placeholder: Element, ancestors: Node[], ancestorsOfPreviousScript: Node[]) {
	if (placeholder.isConnected) return;
	const removed = [placeholder, ...ancestors].findIndex((node) => !node.parentNode);
	const element = [placeholder, ...ancestors][removed];
	const parent = ancestors[removed];
	if (
		parent?.isConnected &&
		ancestorsOfPreviousScript.includes(parent) &&
		!ancestorsOfPreviousScript.includes(element)
	) {
		nativeAppendChild.call(parent, element);
	}
}

/** The scripts, links and special elements of a pierced fragment, including those in declarative shadow roots. */
function findElements(root: ShadowRoot): Element[] {
	const elements: Element[] = [];
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
	while (walker.nextNode()) {
		const element = walker.currentNode as Element;
		const { localName } = element;
		if (
			/^(script|link|style|base|meta|wf-html|wf-head|wf-body)$/.test(localName) ||
			hasEventHandlerAttribute(element) ||
			isHeldBackNestedIframe(element)
		) {
			elements.push(element);
		}
		if (element.shadowRoot) elements.push(...findElements(element.shadowRoot));
		if (localName === 'template') restoreTemplate(element as HTMLTemplateElement);
	}
	return elements;
}

/** Undoes what the gateway did to the scripts in a template, so that they run when the fragment uses the template. */
function restoreTemplate({ content }: HTMLTemplateElement) {
	if (!content) return;
	content.querySelectorAll('script').forEach(restoreScriptType);
	content.querySelectorAll<HTMLLinkElement>('link[rel*=inert-]').forEach(restoreLinkRel);
	content.querySelectorAll('template').forEach(restoreTemplate);
}

/**
 * Restore the original script type and erase any signs of us making the script inert.
 */
function restoreScriptType(script: Element) {
	const scriptType = script.getAttribute('data-script-type');
	if (script.getAttribute('type') !== 'inert') return;
	script.removeAttribute('data-script-type');
	if (scriptType !== null) script.setAttribute('type', scriptType);
	else script.removeAttribute('type');
}

// Rewrite the tagname for special custom elements that the gateway creates.
// Remove the WF-* prefix, but only for those elements.
const WF_CUSTOM_ELEMENTS = new Map([
	['wf-html', document.documentElement],
	['wf-head', document.head],
	['wf-body', document.body],
]);
export function patchSpecialHtmlElement(node: Element, fragmentDocument: FragmentDocument) {
	const { localName } = node;
	if (!localName.startsWith('wf-')) return;
	const mappedElement = WF_CUSTOM_ELEMENTS.get(localName);
	if (mappedElement && !Object.hasOwn(node, 'tagName')) {
		const name = localName.slice('wf-'.length).toUpperCase();
		Object.defineProperties(node, {
			clientWidth: { get: () => mappedElement.clientWidth, configurable: true },
			clientHeight: { get: () => mappedElement.clientHeight, configurable: true },
			nodeName: { get: () => name, configurable: true },
			tagName: { get: () => name, configurable: true },
		});

		// if the node is WF-HEAD, we are done
		if (name === 'HEAD') return;

		// otherwise we need to patch addEventListener and removeEventListener to support retargeting to main <html> and <body> elements
		const { document } = fragmentDocument;
		node.addEventListener = document.addEventListener;
		node.removeEventListener = document.removeEventListener;
		if (name === 'BODY') patchBodyEventHandlers(node, fragmentDocument);
	}
}
