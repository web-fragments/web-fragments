import { assert } from './utils/assert';
import { getInternalReference } from './iframe-patches';

export function reframedDomInsertion<T extends Node>(
	nodeToInsert: T,
	doInsertTheNode: Function,
	iframeDocument?: Document,
): T {
	// if we are operating outside of a reframed DOM or the appended child is not an element, then just append
	if (!iframeDocument) {
		return doInsertTheNode();
	}

	// a DocumentFragment inserts all of its children at once, so treat it like a container element
	if (nodeToInsert instanceof DocumentFragment) {
		nodeToInsert
			.querySelectorAll('wf-html, wf-head, wf-body')
			.forEach((element) => patchSpecialHtmlElement(element, iframeDocument));
	} else if (!(nodeToInsert instanceof HTMLElement)) {
		return doInsertTheNode();
	}

	// if the child's prototype is directly HTMLElement, then check if this is a HTML/BODY/HEAD element and rewrite it
	if (nodeToInsert instanceof HTMLElement && Object.getPrototypeOf(nodeToInsert) === HTMLElement.prototype) {
		patchSpecialHtmlElement(nodeToInsert, iframeDocument);
	}

	// if the child is a script, then append and execute it in a reframed context
	if (nodeToInsert instanceof HTMLScriptElement) {
		const execScript = prepareScriptForReframedExecution(nodeToInsert, iframeDocument);
		const returnVal = doInsertTheNode();
		if (execScript) attachScriptsToIframe({ inertScript: nodeToInsert, execScript, iframeDocument });
		return returnVal;
	}

	// if it's a preload or prefetch link for a script then append it to the iframe and leave an inert node in the reframed DOM
	if (
		nodeToInsert instanceof HTMLLinkElement &&
		(nodeToInsert.rel === 'preload' || nodeToInsert.rel === 'prefetch' || nodeToInsert.rel === 'modulepreload')
	) {
		setInertLinkRel(nodeToInsert);
		const returnVal = doInsertTheNode();
		executeInertPreloadLink(nodeToInsert, iframeDocument);
		return returnVal;
	}

	const nestedScriptsAndLinks: NodeListOf<HTMLScriptElement | HTMLLinkElement> = (
		nodeToInsert as unknown as ParentNode
	).querySelectorAll?.('script,link[rel=preload],link[rel=prefetch],link[rel=modulepreload]');

	// if the child doesn't contains nested scripts or links, then just append it
	if (nestedScriptsAndLinks.length === 0) {
		return doInsertTheNode();
	}

	// otherwise, append the child and execute all nested scripts in a reframed context
	const execute = prepareScriptsAndLinks([...nestedScriptsAndLinks], iframeDocument);
	const returnVal = doInsertTheNode();
	execute();
	return returnVal;
}

/**
 * Handles an insertion of several nodes at once (append, prepend, replaceChildren, replaceWith, before, after) into
 * a reframed DOM.
 *
 * All scripts and preload links across all the nodes are neutralized first, then the insertion runs exactly once, and
 * only then are the scripts restored and executed in the reframed context, in argument order. Neutralizing and
 * restoring around each node separately would restore earlier scripts to their live form before the shared insertion
 * happens, so they would execute in the main JS context.
 *
 * @param nodes the arguments passed to the insertion method; strings become text nodes and can't carry scripts
 * @param doInsertTheNodes performs the native insertion
 * @param iframeDocument the reframed iframe document, or undefined when the insertion is outside of a reframed DOM
 */
export function reframedMultiNodeDomInsertion(
	nodes: (Node | string)[],
	doInsertTheNodes: () => void,
	iframeDocument?: Document,
): void {
	if (!iframeDocument) {
		return doInsertTheNodes();
	}

	// a Set, because a script can be passed both on its own and inside another argument, and must be handled once
	const scriptsAndLinks = new Set<HTMLScriptElement | HTMLLinkElement>();

	for (const node of nodes) {
		if (typeof node === 'string') {
			continue;
		}

		if (node instanceof DocumentFragment) {
			node
				.querySelectorAll('wf-html, wf-head, wf-body')
				.forEach((element) => patchSpecialHtmlElement(element, iframeDocument));
		} else if (node instanceof HTMLElement && Object.getPrototypeOf(node) === HTMLElement.prototype) {
			patchSpecialHtmlElement(node, iframeDocument);
		}

		if (node instanceof HTMLScriptElement) {
			scriptsAndLinks.add(node);
		} else if (isScriptPreloadLink(node)) {
			scriptsAndLinks.add(node);
		} else if (node instanceof Element || node instanceof DocumentFragment) {
			node
				.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
					'script,link[rel=preload],link[rel=prefetch],link[rel=modulepreload]',
				)
				.forEach((element) => scriptsAndLinks.add(element));
		}
	}

	const execute = prepareScriptsAndLinks([...scriptsAndLinks], iframeDocument);
	doInsertTheNodes();
	execute();
}

function isScriptPreloadLink(node: Node): node is HTMLLinkElement {
	return (
		node instanceof HTMLLinkElement &&
		(node.rel === 'preload' || node.rel === 'prefetch' || node.rel === 'modulepreload')
	);
}

/**
 * Prepares scripts and preload links that are about to be inserted into a reframed DOM, so that the insertion itself
 * runs none of them in the main JS context.
 *
 * @returns a function to call right after the insertion, which runs the scripts and links in the reframed context
 */
function prepareScriptsAndLinks(scriptsAndLinks: (HTMLScriptElement | HTMLLinkElement)[], iframeDocument: Document) {
	const execScripts = new Map<HTMLScriptElement, HTMLScriptElement>();

	for (const element of scriptsAndLinks) {
		if (element instanceof HTMLScriptElement) {
			const execScript = prepareScriptForReframedExecution(element, iframeDocument);
			if (execScript) execScripts.set(element, execScript);
		} else {
			// links stay inert in the reframed DOM, as we currently don't have another way of keeping them inert
			setInertLinkRel(element);
		}
	}

	return () => {
		for (const element of scriptsAndLinks) {
			if (element instanceof HTMLScriptElement) {
				const execScript = execScripts.get(element);
				if (execScript) attachScriptsToIframe({ inertScript: element, execScript, iframeDocument });
			} else {
				executeInertPreloadLink(element, iframeDocument);
			}
		}
	};
}

/**
 * Prepares a script that is about to become part of a reframed DOM.
 *
 * The script itself stays in the reframed DOM, where it must never run in the main JS context: it is marked as
 * already started, as the browser does with scripts it has run, so neither this insertion nor any later one (moving
 * the fragment, or the host moving the `<web-fragment>`) runs it there. A copy of it runs in the reframed context.
 *
 * Marking moves the script out of its parent and back, which mutation observers can see. Every script handled here is
 * being inserted, so it is moved anyway, except pierced scripts, which are marked before any fragment code runs.
 *
 * Data blocks are never marked, exactly as the browser never marks them: a data block whose type is changed to
 * JavaScript runs when it's re-inserted or cloned, which consent managers and lazy loaders rely on. The cost is that a
 * data block whose type is changed in place, and that the host page then moves without going through the patches
 * (by moving the `<web-fragment>`), runs in the main JS context, as it would outside of a fragment.
 *
 * @returns the copy of the script to run in the reframed context once it's inserted, or null if nothing should run
 */
function prepareScriptForReframedExecution(
	script: HTMLScriptElement,
	iframeDocument: Document,
): HTMLScriptElement | null {
	if (alreadyExecutedScriptsAndLinks.has(script)) {
		return null;
	}

	// a previous insertion of this script threw before its copy could run, and the script is marked already
	const unexecutedCopy = unexecutedCopies.get(script);
	if (unexecutedCopy) {
		return unexecutedCopy;
	}

	if (getScriptKind(script) === null) {
		return null;
	}

	// The browser starts an inline script without text only once it gets text.
	if (!script.hasAttribute('src') && !script.text) {
		prepareEmptyInlineScript(script, iframeDocument);
		return null;
	}

	// The copy must be made before the script is marked as started, because cloning copies that flag. For the same
	// reason, a script the browser has already marked as started produces a copy that doesn't run: scripts parsed by
	// innerHTML, insertAdjacentHTML() or outerHTML never run, exactly as they wouldn't outside of a fragment.
	const execScript = iframeDocument.importNode(script, true);
	unexecutedCopies.set(script, execScript);
	markScriptAsStarted(script);
	return execScript;
}

/**
 * Copies of scripts made for the reframed context that haven't been attached to the iframe yet.
 */
const unexecutedCopies = new WeakMap<HTMLScriptElement, HTMLScriptElement>();

/**
 * A document without a browsing context, so scripting is disabled in it.
 *
 * The browser marks a script as "already started" when the script is connected to a document, even when scripting is
 * disabled there, and then never runs it again: https://html.spec.whatwg.org/#prepare-the-script-element
 */
const scriptlessDocument = document.implementation.createHTMLDocument('');
// captured before the main window prototypes are patched, so moving a script doesn't go through the patches
const nativeAppendChild = Node.prototype.appendChild;
const nativeInsertBefore = Node.prototype.insertBefore;
const nativeRemoveChild = Node.prototype.removeChild;
const startedScripts = new WeakSet<HTMLScriptElement>();

/**
 * Marks a script as "already started", so the browser never runs it, wherever it is inserted later.
 *
 * The script is connected to a scriptless document for a moment and then put back where it was. An inline script
 * without text gets a placeholder text for that moment, as the browser starts only scripts with text or a `src`.
 */
function markScriptAsStarted(script: HTMLScriptElement) {
	if (startedScripts.has(script)) {
		return;
	}

	const parent = script.parentNode;
	const nextSibling = script.nextSibling;
	const placeholder = !script.hasAttribute('src') && !script.text ? document.createTextNode('//') : null;

	if (placeholder) nativeAppendChild.call(script, placeholder);
	nativeAppendChild.call(scriptlessDocument.body, script);
	if (placeholder) nativeRemoveChild.call(script, placeholder);

	if (parent) {
		nativeInsertBefore.call(parent, script, nextSibling);
	} else {
		nativeRemoveChild.call(scriptlessDocument.body, script);
	}

	startedScripts.add(script);
}

/**
 * The essences of the JavaScript MIME types: https://mimesniff.spec.whatwg.org/#javascript-mime-type
 */
const JAVASCRIPT_MIME_TYPES = new Set([
	'application/ecmascript',
	'application/javascript',
	'application/x-ecmascript',
	'application/x-javascript',
	'text/ecmascript',
	'text/javascript',
	'text/javascript1.0',
	'text/javascript1.1',
	'text/javascript1.2',
	'text/javascript1.3',
	'text/javascript1.4',
	'text/javascript1.5',
	'text/jscript',
	'text/livescript',
	'text/x-ecmascript',
	'text/x-javascript',
]);

/**
 * Classifies a script by its type the way the browser does: https://html.spec.whatwg.org/#prepare-the-script-element
 *
 * @returns the kind of script, or null for a data block, which the browser never runs
 */
export function getScriptKind(
	script: HTMLScriptElement,
): 'classic' | 'module' | 'importmap' | 'speculationrules' | null {
	const type = script.getAttribute('type');
	const language = script.getAttribute('language');

	if (type === '' || (type === null && !language)) {
		return 'classic';
	}

	// the type attribute is stripped of leading and trailing ASCII whitespace, the legacy language attribute isn't
	const typeString = (
		type !== null ? type.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '') : `text/${language}`
	).toLowerCase();

	if (JAVASCRIPT_MIME_TYPES.has(typeString)) return 'classic';
	if (typeString === 'module' || typeString === 'importmap' || typeString === 'speculationrules') return typeString;
	return null;
}

export function executeScriptsInPiercedFragment(shadowRoot: ShadowRoot, iframe: HTMLIFrameElement) {
	const iframeDocument = iframe.contentDocument;
	assert(iframeDocument !== null, 'iframe.contentDocument is not defined');

	// In addition to executing scripts, we also need to patch wf- tags if they are present so that the scripts see them
	// without the prefix.
	[...shadowRoot.querySelectorAll('wf-html, wf-body, wf-head')].forEach((element) =>
		patchSpecialHtmlElement(element, iframeDocument),
	);

	const scriptsAndLinks = [
		...shadowRoot.querySelectorAll(
			'link[rel=inert-preload],link[rel=inert-prefetch],link[rel=inert-modulepreload],script',
		),
	] as (HTMLLinkElement | HTMLScriptElement)[];

	scriptsAndLinks.forEach((inertElement) => {
		if (inertElement instanceof HTMLLinkElement) {
			executeInertPreloadLink(inertElement, iframeDocument);
		} else {
			restoreScriptType(inertElement);
			const execScript = prepareScriptForReframedExecution(inertElement, iframeDocument);
			if (execScript) attachScriptsToIframe({ inertScript: inertElement, execScript, iframeDocument });
		}
	});
}

/**
 * Weak map of scripts running in the iframe to their inert clones in the reframed DOM.
 */
export const execToInertScriptMap = new WeakMap<HTMLScriptElement, HTMLScriptElement>();
export const alreadyExecutedScriptsAndLinks = new WeakSet<HTMLScriptElement | HTMLLinkElement>();

export function executeInertPreloadLink(inertLink: HTMLLinkElement, iframeDocument: Document): boolean {
	// If the inert link has already been evaluated but later re-added to the DOM via any DOM insertion method
	// (i.e insertBefore() and appendChild()), do not evaluate the link again
	if (alreadyExecutedScriptsAndLinks.has(inertLink)) {
		return false;
	}

	// If the link does not have a valid href attribute then skip
	if (!inertLink.href) return false;

	const execLink = iframeDocument.importNode(inertLink, true);
	restoreLinkRel(execLink);

	// Grab the Event constructor from the iframe
	const Event = iframeDocument.defaultView!.Event;

	// Redispatch the load event onto the inert link in the reframed dom
	execLink.addEventListener('load', () => {
		inertLink.dispatchEvent(new Event('load', { cancelable: false }));
	});

	// Redispatch the error event onto the inert link in the reframed dom
	execLink.addEventListener('error', () => {
		inertLink.dispatchEvent(new Event('error', { cancelable: false }));
	});

	getInternalReference(iframeDocument, 'body').appendChild(execLink);
	alreadyExecutedScriptsAndLinks.add(inertLink);

	return true;
}

/**
 * Attaches exec scripts to iframe and keeps a record of already evaluated scripts
 * @param inertScript inert script already appended to a document within reframed DOM
 * @param execScript exec script to be attached to the iframe document.
 * @param iframeDocument iframe document in which the script should execute.
 */
export function attachScriptsToIframe({
	inertScript,
	execScript,
	iframeDocument,
}: {
	inertScript: HTMLScriptElement;
	execScript?: HTMLScriptElement;
	iframeDocument: Document;
}) {
	if (!execScript) {
		execScript = iframeDocument.importNode(inertScript, true);
	}

	// the following line will append the executable script to iframe
	// - inline scripts (script with textContent) will be executed synchronously when attached
	// - external scripts (with src attribute) will execute once the current turn of the event loop unwinds
	execToInertScriptMap.set(execScript, inertScript);
	unexecutedCopies.delete(inertScript);

	// redispatch the load event onto the inert script in the reframed dom
	execScript.addEventListener('load', () => {
		inertScript.dispatchEvent(new Event('load', { cancelable: false }));
	});

	// redispatch the error event onto the inert script in the reframed dom
	execScript.addEventListener('error', () => {
		inertScript.dispatchEvent(new Event('error', { cancelable: false }));
	});

	getInternalReference(iframeDocument, 'body').appendChild(execScript);
	alreadyExecutedScriptsAndLinks.add(inertScript);
}

/**
 * Restore the original script type and erase any signs of us making the script inert.
 *
 * @param script
 */
function restoreScriptType(script: HTMLScriptElement) {
	const scriptType = script.getAttribute('data-script-type');
	script.removeAttribute('data-script-type');
	script.removeAttribute('type');
	if (scriptType) {
		script.setAttribute('type', scriptType);
	}
}

/**
 * Neutralizes the original link, so that it doesn't result in a duplicate network call
 *
 * TODO: This neutralization method cause hydration errors.
 *       Is it possible to make the link inert without exposing that information to the application?
 *
 * @param link The preload/prefetch link
 */
function setInertLinkRel(link: HTMLLinkElement) {
	const linkRel = link.rel;
	if (linkRel) {
		link.rel = 'inert-' + linkRel;
	}
}

/**
 * Reverses the `setInertLinkRel` operation.
 *
 * @param link The preload/prefetch link
 */
function restoreLinkRel(link: HTMLLinkElement) {
	const linkRel = link.rel;
	if (linkRel && linkRel.startsWith('inert-')) {
		// strip the 'inert-' prefix
		link.rel = linkRel.slice(6);
	}
}

/**
 * Inline scripts without text are not evaluated until they get their text.
 *
 * We prepare these scripts for future execution by:
 * - appending a copy of the script to the iframe document
 * - marking the original script as already started, so that it never executes in the main JS context
 * - patching the script's appendChild method to also append to the copy, which executes the script in the reframed
 *   context
 *
 * If text is appended later, the script then executes in the reframed context.
 *
 * @param script Script element to prepare
 * @param iframeDocument Reframed iframe document
 */
function prepareEmptyInlineScript(script: HTMLScriptElement, iframeDocument: Document) {
	// We must copy the script before marking it, otherwise the copy would be marked as well
	const execScript = iframeDocument.importNode(script, true);
	const inertScript = script;

	markScriptAsStarted(inertScript);
	attachScriptsToIframe({ inertScript, execScript, iframeDocument });

	const origScriptAppendChild = inertScript.appendChild;
	inertScript.appendChild = function (node) {
		origScriptAppendChild.call(inertScript, node);
		execScript.appendChild.call(execScript, iframeDocument.importNode(node, true));
		// restore appendChild since only the first invocation should executes a script
		inertScript.appendChild = origScriptAppendChild;
		return node;
	};
}

// Rewrite the tagname for special custom elements added by writable-dom.
// Remove the WF-* prefix, but only for those elements.
//
// TODO: optimize patch for tagname rewrite to short circuit earlier,
// otherwise we potentially need to run this check millions/billions of times
const WF_CUSTOM_ELEMENTS = new Map([
	['WF-HTML', document.documentElement],
	['WF-HEAD', document.head],
	['WF-BODY', document.body],
]);
function patchSpecialHtmlElement(node: Element, iframeDocument: Document) {
	const originalTagName = node.tagName;
	const mappedElement = WF_CUSTOM_ELEMENTS.get(originalTagName);
	if (mappedElement) {
		Object.defineProperties(node, {
			clientWidth: {
				get() {
					return mappedElement.clientWidth;
				},
			},
			clientHeight: {
				get() {
					return mappedElement.clientHeight;
				},
			},
			nodeName: {
				get() {
					return originalTagName.replace(/^WF-/i, '');
				},
			},
			tagName: {
				get() {
					return originalTagName.replace(/^WF-/i, '');
				},
			},
		});

		// if the node is WF-HEAD, we are done
		if (node.tagName === 'HEAD') {
			return;
		}

		// otherwise we need to patch addEventListener and removeEventListener to support retargeting to main <html> and <body> elements
		node.addEventListener = iframeDocument.addEventListener;
		node.removeEventListener = iframeDocument.removeEventListener;
	}
}
