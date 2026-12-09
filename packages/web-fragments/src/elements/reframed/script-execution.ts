import { assert } from './utils/assert';
import { getInternalReference } from './iframe-patches';
import type { NestedIframes } from './reframed';

export function reframedDomInsertion<T extends Node>(
	nodeToInsert: T,
	doInsertTheNode: (replacement?: Node) => any,
	iframeDocument?: Document,
	parentNode?: Node,
	nestedIframes?: NestedIframes,
): T {
	// if we are operating outside of a reframed DOM or the appended child is not an element, then just append
	if (!iframeDocument) {
		return doInsertTheNode();
	}

	// in a fragment that opted in with exportNamedIframes, named iframes are inserted into the light DOM of the
	// fragment's host and rendered through a placeholder slot, see nested-iframes.ts
	const prepared = nestedIframes?.prepare(nodeToInsert);
	if (prepared) {
		const insertTheNode = doInsertTheNode;
		doInsertTheNode = () => {
			const returnVal = insertTheNode(prepared.replacement ?? undefined);
			nestedIframes!.flush();
			// like the native DOM methods, return the node the caller inserted, even if we inserted a placeholder instead
			return prepared.replacement ? nodeToInsert : returnVal;
		};
	}

	// if the parent is an inline script that was inserted without any content, then this insertion gives it its content
	if (parentNode instanceof HTMLScriptElement && emptyInlineScripts.has(parentNode)) {
		return insertIntoEmptyInlineScript(parentNode, doInsertTheNode, iframeDocument);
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
		setInertScriptType(nodeToInsert);
		const returnVal = doInsertTheNode();
		restoreScriptType(nodeToInsert);
		executeInertScript(nodeToInsert, iframeDocument);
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
	nestedScriptsAndLinks.forEach((element) => makeElementInert(element));
	const returnVal = doInsertTheNode();
	nestedScriptsAndLinks.forEach((element) => restoreElement(element));
	nestedScriptsAndLinks.forEach((element) => executeElement(element, iframeDocument));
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
 * @param doInsertTheNodes performs the native insertion of the nodes it's called with
 * @param iframeDocument the reframed iframe document, or undefined when the insertion is outside of a reframed DOM
 * @param parentNode the node that the nodes are inserted into
 * @param nestedIframes the named-iframe handling of the fragment, if it opted in with exportNamedIframes
 */
export function reframedMultiNodeDomInsertion(
	nodes: (Node | string)[],
	doInsertTheNodes: (nodesToInsert: (Node | string)[]) => void,
	iframeDocument?: Document,
	parentNode?: Node | null,
	nestedIframes?: NestedIframes,
): void {
	if (!iframeDocument) {
		return doInsertTheNodes(nodes);
	}

	// named iframes are inserted as placeholders, see nested-iframes.ts
	const nodesToInsert = nestedIframes
		? nodes.map((node) => (node instanceof Node && nestedIframes.prepare(node)?.replacement) || node)
		: nodes;

	// if the parent is an inline script that was inserted without any content, then this insertion gives it its content
	if (parentNode instanceof HTMLScriptElement && emptyInlineScripts.has(parentNode)) {
		insertIntoEmptyInlineScript(parentNode, () => doInsertTheNodes(nodesToInsert), iframeDocument);
		return;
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

		if (node instanceof HTMLScriptElement || isScriptPreloadLink(node)) {
			scriptsAndLinks.add(node);
		} else if (node instanceof Element || node instanceof DocumentFragment) {
			node
				.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
					'script,link[rel=preload],link[rel=prefetch],link[rel=modulepreload]',
				)
				.forEach((element) => scriptsAndLinks.add(element));
		}
	}

	scriptsAndLinks.forEach((element) => makeElementInert(element));
	try {
		doInsertTheNodes(nodesToInsert);
	} finally {
		// restore even when the insertion throws (for example a HierarchyRequestError), so the scripts aren't left inert
		scriptsAndLinks.forEach((element) => restoreElement(element));
	}
	nestedIframes?.flush();
	scriptsAndLinks.forEach((element) => executeElement(element, iframeDocument));
}

function isScriptPreloadLink(node: Node): node is HTMLLinkElement {
	return (
		node instanceof HTMLLinkElement &&
		(node.rel === 'preload' || node.rel === 'prefetch' || node.rel === 'modulepreload')
	);
}

function makeElementInert(element: HTMLScriptElement | HTMLLinkElement) {
	if (element instanceof HTMLScriptElement) {
		setInertScriptType(element);
	} else {
		setInertLinkRel(element);
	}
}

function restoreElement(element: HTMLScriptElement | HTMLLinkElement) {
	if (element instanceof HTMLScriptElement) {
		restoreScriptType(element);
	} else {
		// don't restore links as we currently don't have another way of keeping them inert
	}
}

function executeElement(element: HTMLScriptElement | HTMLLinkElement, iframeDocument: Document) {
	if (element instanceof HTMLScriptElement) {
		executeInertScript(element, iframeDocument);
	} else {
		executeInertPreloadLink(element, iframeDocument);
	}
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
			parserInsertedScripts.add(inertElement);
			executeInertScript(inertElement, iframeDocument);
		}
	});
}

/**
 * Scripts that are part of the fragment's html (as opposed to scripts that the fragment's code inserts).
 *
 * The browser runs these with the semantics of parser-inserted scripts: module scripts and `defer` scripts run in
 * document order once the html has been parsed, before DOMContentLoaded.
 */
const parserInsertedScripts = new WeakSet<HTMLScriptElement>();

/**
 * Marks a script as part of the fragment's html, as if the browser's html parser inserted it.
 */
export function markParserInserted(script: HTMLScriptElement) {
	parserInsertedScripts.add(script);
}

type ParsingState = {
	/** module and defer scripts of the fragment's html, in document order, waiting for the html to be parsed */
	deferredScripts: HTMLScriptElement[];
	/** settle once the parser-blocking scripts of the fragment's html have run or failed to load */
	parserBlockingScripts: Promise<void>[];
};

/**
 * Iframe documents whose fragment html is being parsed (streamed or pierced).
 */
const documentsBeingParsed = new WeakMap<Document, ParsingState>();

/**
 * Starts deferring the module and `defer` scripts of the fragment's html until `executeDeferredScripts()` is called.
 */
export function startParsing(iframeDocument: Document) {
	documentsBeingParsed.set(iframeDocument, { deferredScripts: [], parserBlockingScripts: [] });
}

/**
 * Runs the module and `defer` scripts of the fragment's html once all of its html has been parsed, like the browser does
 * at the end of parsing a document:
 * - after the parser-blocking scripts have run,
 * - one at a time in document order, while external scripts are fetched in parallel (see `preloadDeferredScript()`),
 * - and the returned promise settles once they all ran (or failed to load), which is when DOMContentLoaded fires.
 */
export async function executeDeferredScripts(iframeDocument: Document): Promise<void> {
	const parsingState = documentsBeingParsed.get(iframeDocument);
	if (!parsingState) return;
	documentsBeingParsed.delete(iframeDocument);

	await Promise.all(parsingState.parserBlockingScripts);

	let externalScriptsRunning: Promise<void>[] = [];
	for (const inertScript of parsingState.deferredScripts) {
		const execScript = createExecScript(inertScript, iframeDocument);

		if (inertScript.src) {
			// Scripts inserted with async=false run in the order they were inserted, as soon as they are fetched.
			execScript.async = false;
			externalScriptsRunning.push(scriptSettled(execScript));
			appendExecScript(inertScript, execScript, iframeDocument);
		} else {
			// The browser runs an inline module script that is inserted by script as soon as its imports are fetched,
			// regardless of the scripts before it, so we insert it only once those have run.
			await Promise.all(externalScriptsRunning);
			externalScriptsRunning = [];
			await executeInlineModuleScript(inertScript, execScript, iframeDocument);
		}
	}
	await Promise.all(externalScriptsRunning);
}

/**
 * Starts downloading an external module or `defer` script of the fragment's html right away, even though it runs later.
 *
 * Browsers download these scripts while they parse the html. We insert them into the iframe only when it's their turn to
 * run, so without the preload their download would wait for the rest of the html and for the inline modules before them.
 *
 * The imports of inline modules aren't preloaded, because we'd have to parse the scripts to find them. Fragments can
 * preload those with `<link rel="modulepreload">`.
 */
function preloadDeferredScript(inertScript: HTMLScriptElement, iframeDocument: Document) {
	if (!inertScript.src) return;

	const link = document.createElement('link');
	if (inertScript.getAttribute('type') === 'module') {
		link.rel = 'modulepreload';
	} else {
		link.rel = 'preload';
		link.as = 'script';
	}

	// The browser reuses the download only if the script is requested in the same way.
	for (const attribute of ['crossorigin', 'integrity', 'referrerpolicy']) {
		const value = inertScript.getAttribute(attribute);
		if (value !== null) link.setAttribute(attribute, value);
	}
	// Browsers hide the nonce attribute of connected elements, so read the property.
	if (inertScript.nonce) link.nonce = inertScript.nonce;
	// Browsers download module and defer scripts with a low priority by default, but preloads with a high one.
	link.setAttribute('fetchpriority', inertScript.getAttribute('fetchpriority') ?? 'low');
	// Like the src of the script that runs in the iframe, the url is resolved against the iframe document.
	link.setAttribute('href', inertScript.getAttribute('src')!);

	getInternalReference(iframeDocument, 'body').appendChild(iframeDocument.importNode(link, true));
}

/**
 * Returns true if the browser would run the script after the html is parsed, if the script were part of the html.
 */
function isDeferredScript(script: HTMLScriptElement): boolean {
	// The `async` property is true for scripts that weren't created by the parser, so we check the attribute.
	if (script.hasAttribute('async')) return false;

	if (script.getAttribute('type') === 'module') return true;

	return !!script.src && script.hasAttribute('defer') && !script.noModule;
}

/**
 * Returns true if the browser would stop parsing the html until the script has run, if it were part of the html.
 */
function isParserBlockingScript(script: HTMLScriptElement): boolean {
	return (
		!!script.src &&
		script.getAttribute('type') !== 'module' &&
		!script.hasAttribute('async') &&
		!script.hasAttribute('defer') &&
		!script.noModule
	);
}

/**
 * Returns a promise that resolves once the external script has run, or failed to load.
 */
function scriptSettled(execScript: HTMLScriptElement): Promise<void> {
	return new Promise((resolve) => {
		// The iframe's addEventListener is patched to retarget listeners to the reframed DOM,
		// so we use the main window's unpatched one.
		unpatchedAddEventListener.call(execScript, 'load', () => resolve());
		unpatchedAddEventListener.call(execScript, 'error', () => resolve());
	});
}

const unpatchedAddEventListener = EventTarget.prototype.addEventListener;
const unpatchedRemoveEventListener = EventTarget.prototype.removeEventListener;

/**
 * Makes the name of the global property through which an inline module script tells reframed that it started to run
 * unique for each script. A script can start after we stopped waiting for it, and must not be mistaken for a later one.
 */
let inlineModuleCount = 0;

/**
 * How long (in ms) we keep waiting for an inline module script to start after an error that might not be its own.
 *
 * Browsers report an import that throws or can't be resolved only as an `error` event on the window, and nothing in the
 * event reliably tells it apart from an unrelated error, for example in a timer of another script. After an unrelated
 * error the script still starts once its imports are loaded; after its own error it never does, so the wait must end.
 */
const unattributedErrorGracePeriod = 1000;

/**
 * Runs an inline module script and returns a promise that resolves once it has run.
 *
 * The browser doesn't fire a `load` event for inline scripts, so the script itself tells us when it starts to run:
 * the first statement of its body calls back into reframed. Its imports run before it, and its body runs synchronously
 * until its end or its first top-level await, so it has run by the next task. Like the browser, we don't wait for its
 * top-level awaits.
 *
 * The promise also resolves if the script doesn't run at all: when one of its imports fails to load (`error` event),
 * when it has a syntax error, one of its imports throws or can't be resolved (`error` event on the iframe window, see
 * `unattributedErrorGracePeriod`), or when the fragment's Content-Security-Policy blocks it (`securitypolicyviolation`
 * event). A Content-Security-Policy that allows the script by its hash doesn't match the script with the callback, so in
 * that case we run the original script without waiting for it.
 */
function executeInlineModuleScript(
	inertScript: HTMLScriptElement,
	execScript: HTMLScriptElement,
	iframeDocument: Document,
): Promise<void> {
	const iframeWindow = iframeDocument.defaultView!;
	const startedSymbolKey = `web-fragments:inline-module-started:${++inlineModuleCount}`;
	const startedSymbol = Symbol.for(startedSymbolKey);

	return new Promise<void>((resolve) => {
		let gracePeriodTimer: ReturnType<typeof setTimeout> | undefined;

		const done = () => {
			clearTimeout(gracePeriodTimer);
			Reflect.deleteProperty(iframeWindow, startedSymbol);
			unpatchedRemoveEventListener.call(execScript, 'error', done);
			unpatchedRemoveEventListener.call(iframeWindow, 'error', onWindowError);
			unpatchedRemoveEventListener.call(iframeDocument, 'securitypolicyviolation', onViolation);
			resolve();
		};
		const onWindowError = (event: Event) => {
			if ((event as ErrorEvent).error?.name === 'SyntaxError') {
				done();
			} else {
				gracePeriodTimer ??= setTimeout(done, unattributedErrorGracePeriod);
			}
		};
		const onViolation = (event: Event) => {
			if (event.target !== execScript) return;
			done();
			const unmodifiedExecScript = createExecScript(inertScript, iframeDocument);
			appendExecScript(inertScript, unmodifiedExecScript, iframeDocument);
		};

		Object.defineProperty(iframeWindow, startedSymbol, {
			// the rest of the script runs synchronously after this callback, so it has run by the next task
			value: () => setTimeout(done),
			configurable: true,
		});
		unpatchedAddEventListener.call(execScript, 'error', done);
		unpatchedAddEventListener.call(iframeWindow, 'error', onWindowError);
		unpatchedAddEventListener.call(iframeDocument, 'securitypolicyviolation', onViolation);

		// Keep the callback on the first line, so that the line numbers of the script don't change.
		execScript.text = `globalThis[Symbol.for('${startedSymbolKey}')]?.();${execScript.text}`;
		appendExecScript(inertScript, execScript, iframeDocument);
	});
}

/**
 * Weak map of scripts running in the iframe to their inert clones in the reframed DOM.
 */
export const execToInertScriptMap = new WeakMap<HTMLScriptElement, HTMLScriptElement>();
export const alreadyExecutedScriptsAndLinks = new WeakSet<HTMLScriptElement | HTMLLinkElement>();

/**
 * Inline scripts in the reframed DOM that were inserted without any content, and so haven't executed yet.
 */
const emptyInlineScripts = new WeakSet<HTMLScriptElement>();

/**
 * Inserts content into an inline script that was inserted without any content, and executes it in the reframed context.
 *
 * Browsers run such a script once content is inserted into it. The script is still inert while the content is inserted,
 * so it doesn't execute in the main context; we then restore its type and execute it in the iframe.
 */
function insertIntoEmptyInlineScript(
	inertScript: HTMLScriptElement,
	doInsertTheNode: Function,
	iframeDocument: Document,
) {
	const returnVal = doInsertTheNode();

	if (inertScript.textContent) {
		emptyInlineScripts.delete(inertScript);
		restoreScriptType(inertScript);
		executeInertScript(inertScript, iframeDocument);
	}
	return returnVal;
}

/**
 * Executes a script in a reframed JS context.
 * @param inertScript inert script already appended to a document within reframed DOM
 * @param iframeDocument iframe document in which the script should execute.
 * @returns true if the script executed, false if it was ignored
 */
export function executeInertScript(inertScript: HTMLScriptElement, iframeDocument: Document): boolean {
	// If the inert script has already been evaluated but later re-added to the DOM via any DOM insertion method
	// (i.e insertBefore() and appendChild()), do not evaluate the script again
	if (alreadyExecutedScriptsAndLinks.has(inertScript)) {
		return false;
	}

	// If the script does not have a valid type attribute, treat the script node as a data block.
	// We can add the data block directly to the main document instead of the iframe context.
	const validScriptTypes = ['module', 'text/javascript', 'importmap', 'speculationrules', '', null];
	if (!validScriptTypes.includes(inertScript.getAttribute('type'))) {
		return false;
	}

	// Like browsers, don't run an inline script without any content yet. It runs once content is inserted into it,
	// for example when its text arrives in a later chunk of a streamed fragment response. Until then we keep it inert,
	// so that it can't execute in the main context.
	if (!inertScript.src && !inertScript.textContent) {
		setInertScriptType(inertScript);
		emptyInlineScripts.add(inertScript);
		return false;
	}

	const parsingState = parserInsertedScripts.has(inertScript) ? documentsBeingParsed.get(iframeDocument) : undefined;

	if (parsingState && isDeferredScript(inertScript)) {
		// Like the browser, run module and defer scripts of the fragment's html once all of the html has been parsed.
		parsingState.deferredScripts.push(inertScript);
		alreadyExecutedScriptsAndLinks.add(inertScript);
		preloadDeferredScript(inertScript, iframeDocument);
		return true;
	}

	const execScript = attachScriptsToIframe({ inertScript, iframeDocument });

	if (parsingState && isParserBlockingScript(inertScript)) {
		parsingState.parserBlockingScripts.push(scriptSettled(execScript));
	}

	return true;
}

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
}): HTMLScriptElement {
	execScript ??= createExecScript(inertScript, iframeDocument);

	// the following line will append the executable script to iframe
	// - inline scripts (script with textContent) will be executed synchronously when attached
	// - external scripts (with src attribute) will execute once the current turn of the event loop unwinds
	appendExecScript(inertScript, execScript, iframeDocument);
	return execScript;
}

/**
 * Creates the copy of an inert script that runs in the iframe, and dispatches its load and error events again on the
 * inert script in the reframed DOM.
 */
function createExecScript(inertScript: HTMLScriptElement, iframeDocument: Document): HTMLScriptElement {
	const execScript = iframeDocument.importNode(inertScript, true);

	execToInertScriptMap.set(execScript, inertScript);

	// redispatch the load event onto the inert script in the reframed dom
	execScript.addEventListener('load', () => {
		inertScript.dispatchEvent(new Event('load', { cancelable: false }));
	});

	// redispatch the error event onto the inert script in the reframed dom
	execScript.addEventListener('error', () => {
		inertScript.dispatchEvent(new Event('error', { cancelable: false }));
	});

	return execScript;
}

function appendExecScript(inertScript: HTMLScriptElement, execScript: HTMLScriptElement, iframeDocument: Document) {
	getInternalReference(iframeDocument, 'body').appendChild(execScript);
	alreadyExecutedScriptsAndLinks.add(inertScript);
}

/**
 * Set the type attribute of a script element to "inert".
 *
 * This prevents the script from executing in the main JS context when the script is attached to the main document.
 *
 * @param script
 */
function setInertScriptType(script: HTMLScriptElement) {
	const scriptType = script.type;
	if (scriptType) {
		script.setAttribute('data-script-type', scriptType);
	}
	script.setAttribute('type', 'inert');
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
