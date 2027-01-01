import { assert } from './utils/assert';
import { patchBodyEventHandlers, setHandlersFromBodyAttributes } from './event-handler-properties';
import { getInternalReference } from './iframe-patches';
import type { NestedIframes } from './reframed';
import {
	heldBackNestedIframeSelector,
	loadHeldBackNestedIframe,
	loadLateNestedIframes,
	nestedIframesReadyToLoad,
} from './held-back-nested-iframes';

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

	// if the child is a wf-html/wf-head/wf-body element, then make it act like the html/head/body element
	if (nodeToInsert instanceof HTMLElement) {
		patchSpecialHtmlElement(nodeToInsert, iframeDocument);
		// it's before all scripts that are inserted with it
		setHandlersOfReachedBody(nodeToInsert, iframeDocument);
	}

	// if the child is a script, then append and execute it in a reframed context
	if (nodeToInsert instanceof HTMLScriptElement) {
		prepareScript(nodeToInsert, iframeDocument);
		const returnVal = doInsertTheNode();
		void executeInertScript(nodeToInsert, iframeDocument);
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

	const nestedElements: NodeListOf<HTMLElement> = (nodeToInsert as unknown as ParentNode).querySelectorAll?.(
		'wf-body,script,link[rel=preload],link[rel=prefetch],link[rel=modulepreload]',
	);

	// if the child doesn't contain a nested <body>, script or link, then just append it
	if (nestedElements.length === 0) {
		return doInsertTheNode();
	}

	// otherwise, append the child and execute all nested scripts in a reframed context
	nestedElements.forEach((element) => prepareElement(element, iframeDocument));
	const returnVal = doInsertTheNode();
	nestedElements.forEach((element) => void executeElement(element, iframeDocument));
	return returnVal;
}

/**
 * Handles an insertion of several nodes at once (append, prepend, replaceChildren, replaceWith, before, after) into
 * a reframed DOM.
 *
 * All scripts and preload links across all the nodes are prepared first, then the insertion runs exactly once, and only
 * then are the scripts executed in the reframed context, in argument order.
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
	const elementsToRun = new Set<HTMLElement>();

	for (const node of nodes) {
		if (typeof node === 'string') {
			continue;
		}

		if (node instanceof DocumentFragment) {
			node
				.querySelectorAll('wf-html, wf-head, wf-body')
				.forEach((element) => patchSpecialHtmlElement(element, iframeDocument));
		} else if (node instanceof HTMLElement) {
			patchSpecialHtmlElement(node, iframeDocument);
			if (unreachedBodies.has(node)) elementsToRun.add(node);
		}

		if (node instanceof HTMLScriptElement || isScriptPreloadLink(node)) {
			elementsToRun.add(node);
		} else if (node instanceof Element || node instanceof DocumentFragment) {
			node
				.querySelectorAll<HTMLElement>('wf-body,script,link[rel=preload],link[rel=prefetch],link[rel=modulepreload]')
				.forEach((element) => elementsToRun.add(element));
		}
	}

	elementsToRun.forEach((element) => prepareElement(element, iframeDocument));
	doInsertTheNodes(nodesToInsert);
	nestedIframes?.flush();
	elementsToRun.forEach((element) => void executeElement(element, iframeDocument));
}

function isScriptPreloadLink(node: Node): node is HTMLLinkElement {
	return (
		node instanceof HTMLLinkElement &&
		(node.rel === 'preload' || node.rel === 'prefetch' || node.rel === 'modulepreload')
	);
}

/**
 * Prepares a script or preload link that is about to be inserted into a reframed DOM, so that the insertion itself
 * doesn't run or load it in the main JS context.
 */
function prepareElement(element: HTMLElement, iframeDocument: Document) {
	if (element instanceof HTMLScriptElement) {
		prepareScript(element, iframeDocument);
	} else if (element instanceof HTMLLinkElement) {
		// links stay inert in the reframed DOM, as we currently don't have another way of keeping them inert
		setInertLinkRel(element);
	}
}

/**
 * Runs a script, loads a preload link, or sets the handlers of a `<body onload>`.
 *
 * Call it in the order of the html, like the parser: the handlers of the `<body>` replace those that the scripts before
 * it have set.
 *
 * @returns a promise if the element is a parser-blocking script, see `executeInertScript()`
 */
function executeElement(element: HTMLElement, iframeDocument: Document): Promise<void> | undefined {
	if (element instanceof HTMLScriptElement) {
		return executeInertScript(element, iframeDocument);
	}
	if (element instanceof HTMLLinkElement) {
		executeInertPreloadLink(element, iframeDocument);
	} else {
		setHandlersOfReachedBody(element, iframeDocument);
	}
}

/** The `<body>` elements of fragments whose attributes haven't set handlers of the window yet. */
const unreachedBodies = new WeakSet<Element>();

function setHandlersOfReachedBody(element: Element, iframeDocument: Document) {
	// only once, and not again when the <body> is moved
	if (unreachedBodies.delete(element)) setHandlersFromBodyAttributes(element, iframeDocument);
}

/**
 * Copies of scripts that run in the reframed context, for scripts that haven't run yet.
 */
const execCopies = new WeakMap<HTMLScriptElement, HTMLScriptElement>();

/**
 * Prepares a script that is about to become part of a reframed DOM.
 *
 * The script itself stays in the reframed DOM, where it must never run in the main JS context: it is marked as
 * already started, as the browser does with scripts it has run, so neither this insertion nor any later one (moving
 * the fragment, or the host moving the `<web-fragment>`) runs it there. A copy of it runs in the reframed context, see
 * `executeInertScript()`. If the insertion throws, the copy is kept for when the script is inserted again.
 *
 * Data blocks are never marked, exactly as the browser never marks them: a data block whose type is changed to
 * JavaScript runs when it's re-inserted or cloned, which consent managers and lazy loaders rely on. The cost is that a
 * data block whose type is changed in place, and that the host page then moves without going through the patches
 * (by moving the `<web-fragment>`), runs in the main JS context, as it would outside of a fragment.
 */
function prepareScript(script: HTMLScriptElement, iframeDocument: Document) {
	if (alreadyExecutedScriptsAndLinks.has(script) || execCopies.has(script)) {
		return;
	}

	if (getScriptKind(script) === null) {
		// Browsers that don't implement https://github.com/whatwg/html/pull/13031 yet (Firefox) run scripts with whitespace
		// around a type such as `module`, so keep these from running in the main JS context.
		if (/^(module|importmap|speculationrules)$/i.test(stripAsciiWhitespace(script.type))) markScriptAsStarted(script);
		return;
	}

	// The copy must be made before the script is marked as started, because cloning copies that flag. For the same
	// reason, a script the browser has already marked as started produces a copy that doesn't run: scripts parsed by
	// innerHTML, insertAdjacentHTML() or outerHTML never run, exactly as they wouldn't outside of a fragment.
	execCopies.set(script, iframeDocument.importNode(script, true));
	markScriptAsStarted(script);
}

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

/**
 * Marks a script as "already started", so the browser never runs it, wherever it is inserted later.
 *
 * The script is connected to a scriptless document for a moment and then put back where it was. An inline script
 * without text gets a placeholder text for that moment, as the browser starts only scripts with text or a `src`.
 *
 * Mutation observers can see the script move. Every script handled here is being inserted, so it is moved anyway,
 * except pierced scripts, which are all marked before any of them runs.
 */
function markScriptAsStarted(script: HTMLScriptElement) {
	const parent = script.parentNode;
	const nextSibling = script.nextSibling;
	const placeholder = isEmptyInlineScript(script) ? document.createTextNode('//') : null;

	if (placeholder) nativeAppendChild.call(script, placeholder);
	nativeAppendChild.call(scriptlessDocument.body, script);
	if (placeholder) nativeRemoveChild.call(script, placeholder);

	if (parent) {
		nativeInsertBefore.call(parent, script, nextSibling);
	} else {
		// also removes the script from the scriptless document
		document.adoptNode(script);
	}
}

/**
 * The browser starts an inline script without text only once it gets text.
 */
function isEmptyInlineScript(script: HTMLScriptElement): boolean {
	return !script.hasAttribute('src') && !script.text;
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

	const typeString = (type ?? `text/${language}`).toLowerCase();

	// whitespace around the type attribute is ignored for JavaScript MIME types only
	if (
		JAVASCRIPT_MIME_TYPES.has(typeString) ||
		(type !== null && JAVASCRIPT_MIME_TYPES.has(stripAsciiWhitespace(typeString)))
	) {
		return 'classic';
	}
	if (typeString === 'module' || typeString === 'importmap' || typeString === 'speculationrules') return typeString;
	return null;
}

/**
 * Strips the whitespace that the HTML spec ignores around some attributes of a script, which is less than `trim()` strips:
 * https://infra.spec.whatwg.org/#strip-leading-and-trailing-ascii-whitespace
 */
function stripAsciiWhitespace(value: string): string {
	return value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
}

/**
 * Returns the elements of a pierced fragment that the gateway kept from running or loading, and its `<body>`, whose
 * handlers have to be set between the scripts before and after it, in document order.
 */
export function getInertElements(shadowRoot: ShadowRoot): HTMLElement[] {
	return [
		...shadowRoot.querySelectorAll<HTMLElement>(
			`wf-body,link[rel=inert-preload],link[rel=inert-prefetch],link[rel=inert-modulepreload],script,${heldBackNestedIframeSelector}`,
		),
	];
}

/**
 * Runs the scripts of a pierced fragment in the order in which the browser's html parser would run them.
 *
 * Like the parser, it waits for each parser-blocking script (`<script src>` without `async` or `defer`) before it runs
 * the scripts after it, because they can depend on it. Everything before the first such script runs synchronously.
 *
 * @returns a promise that resolves once all scripts ran, except for those that run after parsing (see
 * `executeDeferredScripts()`) or whenever they are loaded (`async` scripts)
 */
export async function executeScriptsInPiercedFragment(
	shadowRoot: ShadowRoot,
	iframe: HTMLIFrameElement,
	inertElements: HTMLElement[],
): Promise<void> {
	const iframeDocument = iframe.contentDocument;
	assert(iframeDocument !== null, 'iframe.contentDocument is not defined');

	// In addition to executing scripts, we also need to patch wf- tags if they are present so that the scripts see them
	// without the prefix.
	[...shadowRoot.querySelectorAll('wf-html, wf-body, wf-head')].forEach((element) =>
		patchSpecialHtmlElement(element, iframeDocument),
	);

	// Prepare all the scripts before the first one runs, so that the fragment's code can't observe it. This also keeps
	// the scripts that wait for their turn from running in the main JS context when the fragment is portaled meanwhile.
	inertElements.forEach((inertElement) => {
		if (inertElement instanceof HTMLScriptElement) {
			restoreScriptType(inertElement);
			parserInsertedScripts.add(inertElement);
			prepareScript(inertElement, iframeDocument);
		}
	});

	for (const [index, inertElement] of inertElements.entries()) {
		if (inertElement instanceof HTMLIFrameElement) {
			await nestedIframesReadyToLoad();
			loadHeldBackNestedIframe(inertElement, shadowRoot);
			continue;
		}

		// does nothing if the fragment's code moved the element while it waited for its turn, because that runs it
		const parserBlockingScriptRun = executeElement(inertElement, iframeDocument);

		if (parserBlockingScriptRun) {
			preloadScriptsAndLinks(inertElements.slice(index + 1), iframeDocument);
			await parserBlockingScriptRun;
		}
	}
	loadLateNestedIframes(shadowRoot);
}

/**
 * Starts the downloads of elements that wait for a parser-blocking script, like the browser's preload scanner does.
 */
function preloadScriptsAndLinks(elements: HTMLElement[], iframeDocument: Document) {
	let importMapPending = false;

	for (const element of elements) {
		if (element instanceof HTMLLinkElement) {
			// Some browsers ignore an import map that is added after the first module started to load.
			if (importMapPending && element.rel === 'inert-modulepreload') continue;
			executeInertPreloadLink(element, iframeDocument);
			continue;
		}
		if (!(element instanceof HTMLScriptElement)) continue;

		const kind = getScriptKind(element);
		if (kind === 'importmap') {
			importMapPending = true;
		} else if ((kind === 'module' && !importMapPending) || (kind === 'classic' && !element.noModule)) {
			preloadScript(element, iframeDocument);
		}
	}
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
 * - one at a time in document order, while external scripts are fetched in parallel (see `preloadScript()`),
 * - and the returned promise settles once they all ran (or failed to load), which is when DOMContentLoaded fires.
 */
export async function executeDeferredScripts(iframeDocument: Document): Promise<void> {
	const parsingState = documentsBeingParsed.get(iframeDocument);
	if (!parsingState) return;
	documentsBeingParsed.delete(iframeDocument);

	await Promise.all(parsingState.parserBlockingScripts);

	let externalScriptsRunning: Promise<void>[] = [];
	for (const inertScript of parsingState.deferredScripts) {
		const execScript = createExecScript(inertScript);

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
 * Scripts whose download was started by `preloadScript()`.
 */
const preloadedScripts = new WeakSet<HTMLScriptElement>();

/**
 * Starts downloading an external script of the fragment's html right away, even though it runs later.
 *
 * Browsers download scripts while they parse the html. We insert them into the iframe only when it's their turn to run,
 * so without the preload their download would wait for the scripts before them, and for module and `defer` scripts also
 * for the rest of the html.
 *
 * The imports of inline modules aren't preloaded, because we'd have to parse the scripts to find them. Fragments can
 * preload those with `<link rel="modulepreload">`.
 */
function preloadScript(inertScript: HTMLScriptElement, iframeDocument: Document) {
	if (!inertScript.src || preloadedScripts.has(inertScript)) return;
	preloadedScripts.add(inertScript);

	const link = document.createElement('link');
	if (getScriptKind(inertScript) === 'module') {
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
	// Browsers download module, defer and async scripts with a low priority by default, but preloads with a high one.
	const defaultPriority = isParserBlockingScript(inertScript) ? 'auto' : 'low';
	link.setAttribute('fetchpriority', inertScript.getAttribute('fetchpriority') ?? defaultPriority);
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

	if (getScriptKind(script) === 'module') return true;

	return !!script.src && script.hasAttribute('defer') && !script.noModule && !isLegacyEventHandlerScript(script);
}

/**
 * Returns true if the browser would stop parsing the html until the script has run, if it were part of the html.
 */
export function isParserBlockingScript(script: HTMLScriptElement): boolean {
	return (
		!!script.src &&
		getScriptKind(script) === 'classic' &&
		!script.hasAttribute('async') &&
		!script.hasAttribute('defer') &&
		!script.noModule &&
		!isLegacyEventHandlerScript(script)
	);
}

/**
 * Checks for a classic `<script for="..." event="...">`, which browsers neither run nor fire any events for, so waiting
 * for it would never end: https://html.spec.whatwg.org/#prepare-the-script-element
 */
function isLegacyEventHandlerScript(script: HTMLScriptElement): boolean {
	const forAttribute = script.getAttribute('for');
	const eventAttribute = script.getAttribute('event');
	if (forAttribute === null || eventAttribute === null) return false;

	const target = stripAsciiWhitespace(forAttribute).toLowerCase();
	const event = stripAsciiWhitespace(eventAttribute).toLowerCase();
	// browsers only run those that are meant for the window's load event, and run them like any other script
	return target !== 'window' || (event !== 'onload' && event !== 'onload()');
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
	// copied before the script runs, because a copy of a script that already started doesn't run
	const unmodifiedCopy = iframeDocument.importNode(execScript, true);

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
			connectExecScript(inertScript, unmodifiedCopy);
			appendExecScript(inertScript, unmodifiedCopy, iframeDocument);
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
 * The setters and methods that give a script its text or its `src` without going through the insertion methods.
 */
const scriptContentMembers = ['text', 'textContent', 'innerText', 'innerHTML', 'src', 'setAttribute'] as const;

/**
 * For each script in `emptyInlineScripts`, functions that undo what `runOnceFilled()` defined on it.
 */
const contentMemberRestorers = new WeakMap<HTMLScriptElement, (() => void)[]>();

/**
 * Makes an inline script that was inserted without any content run once it gets its text or its `src` through a setter
 * or `setAttribute()`, as browsers do.
 *
 * The browser can't run such a script itself, because it's marked as already started (see `prepareScript()`). So until
 * the script runs, it has these members as properties of its own, which trigger the copy that runs in the reframed
 * context. They are defined on the script and not on a prototype, so that no other node is affected.
 *
 * Members that the fragment's code defined on the script itself keep working: ours call them, and put them back once the
 * script runs. If they can't be redefined, they stay as they are, and calling them doesn't make the script run.
 */
function runOnceFilled(inertScript: HTMLScriptElement, iframeDocument: Document) {
	// the script can be inserted again while it's still empty
	if (contentMemberRestorers.has(inertScript)) return;

	const restorers: (() => void)[] = [];
	contentMemberRestorers.set(inertScript, restorers);

	for (const member of scriptContentMembers) {
		const ownDescriptor = Object.getOwnPropertyDescriptor(inertScript, member);
		// the fragment's code locked the script or this member, so leave it alone
		if (ownDescriptor ? !ownDescriptor.configurable : !Object.isExtensible(inertScript)) continue;

		// a member that the fragment's code defined on the script itself, as consent managers do, keeps working
		let owner: object = inertScript;
		while (!Object.hasOwn(owner, member)) {
			owner = Object.getPrototypeOf(owner);
		}
		const descriptor = Object.getOwnPropertyDescriptor(owner, member)!;
		const key = 'value' in descriptor ? 'value' : 'set';
		const original: unknown = descriptor[key];
		if (typeof original !== 'function') continue;

		const patched = function (this: unknown, ...args: unknown[]) {
			// a script that isn't in the fragment's DOM runs when it's inserted again
			return inertScript.getRootNode() === iframeDocument
				? insertIntoEmptyInlineScript(inertScript, () => original.apply(this, args), iframeDocument)
				: original.apply(this, args);
		};
		Object.defineProperty(inertScript, member, { ...descriptor, [key]: patched });

		restorers.push(() => {
			// the fragment's code replaced the member in the meantime, so it's not ours to remove
			if (Object.getOwnPropertyDescriptor(inertScript, member)?.[key] !== patched) return;
			if (ownDescriptor) {
				Object.defineProperty(inertScript, member, ownDescriptor);
			} else {
				Reflect.deleteProperty(inertScript, member);
			}
		});
	}
}

/**
 * Inserts content into an inline script that was inserted without any content, and executes it in the reframed context.
 *
 * Browsers run such a script once content is inserted into it. The script is marked as already started, so it doesn't
 * execute in the main context; its copy gets the same content and attributes and executes in the iframe.
 */
function insertIntoEmptyInlineScript(
	inertScript: HTMLScriptElement,
	doInsertTheNode: Function,
	iframeDocument: Document,
) {
	const returnVal = doInsertTheNode();

	if (execCopies.has(inertScript) && !isEmptyInlineScript(inertScript)) {
		void executeInertScript(inertScript, iframeDocument);
	}
	return returnVal;
}

/**
 * Executes a script in a reframed JS context.
 * @param inertScript inert script already appended to a document within reframed DOM
 * @param iframeDocument iframe document in which the script should execute.
 * @returns a promise that settles once the script ran if it blocks the parsing of the fragment's html, else undefined
 */
export function executeInertScript(
	inertScript: HTMLScriptElement,
	iframeDocument: Document,
): Promise<void> | undefined {
	// If the inert script has already been evaluated but later re-added to the DOM via any DOM insertion method
	// (i.e insertBefore() and appendChild()), do not evaluate the script again
	if (alreadyExecutedScriptsAndLinks.has(inertScript)) {
		return;
	}

	// Data blocks have no copy, and never run. They only live in the reframed DOM.
	if (!execCopies.has(inertScript)) {
		return;
	}

	// Like browsers, don't run an inline script without any content yet. It runs once content is inserted into it,
	// for example when its text arrives in a later chunk of a streamed fragment response.
	if (isEmptyInlineScript(inertScript)) {
		emptyInlineScripts.add(inertScript);
		runOnceFilled(inertScript, iframeDocument);
		return;
	}

	if (emptyInlineScripts.delete(inertScript)) {
		contentMemberRestorers.get(inertScript)?.forEach((restore) => restore());
		contentMemberRestorers.delete(inertScript);
	}

	const parsingState = parserInsertedScripts.has(inertScript) ? documentsBeingParsed.get(iframeDocument) : undefined;

	if (parsingState && isDeferredScript(inertScript)) {
		// Like the browser, run module and defer scripts of the fragment's html once all of the html has been parsed.
		parsingState.deferredScripts.push(inertScript);
		alreadyExecutedScriptsAndLinks.add(inertScript);
		preloadScript(inertScript, iframeDocument);
		return;
	}

	// - inline scripts (script with textContent) will be executed synchronously when attached
	// - external scripts (with src attribute) will execute once the current turn of the event loop unwinds
	const execScript = createExecScript(inertScript);
	appendExecScript(inertScript, execScript, iframeDocument);

	if (parsingState && isParserBlockingScript(inertScript)) {
		const settled = scriptSettled(execScript);
		parsingState.parserBlockingScripts.push(settled);
		return settled;
	}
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
 * Returns the copy of an inert script that runs in the iframe. Each copy can run only once.
 */
function createExecScript(inertScript: HTMLScriptElement): HTMLScriptElement {
	const execScript = execCopies.get(inertScript);
	assert(execScript !== undefined, 'The script has not been prepared, or has already run!');
	execCopies.delete(inertScript);

	// a script that was copied without any content got its content and maybe other attributes since then
	if (isEmptyInlineScript(execScript)) {
		for (const { name } of [...execScript.attributes]) {
			if (!inertScript.hasAttribute(name)) execScript.removeAttribute(name);
		}
		for (const { name, value } of inertScript.attributes) {
			if (name !== 'nonce') execScript.setAttribute(name, value);
		}
		// Browsers hide the nonce attribute of connected elements, so read the property.
		if (inertScript.nonce) execScript.nonce = inertScript.nonce;
		for (const child of inertScript.childNodes) {
			nativeAppendChild.call(execScript, execScript.ownerDocument.importNode(child, true));
		}
	}

	connectExecScript(inertScript, execScript);
	return execScript;
}

/**
 * Links a script that runs in the iframe to its inert script in the reframed DOM, and dispatches its load and error
 * events again on the inert script.
 */
function connectExecScript(inertScript: HTMLScriptElement, execScript: HTMLScriptElement) {
	execToInertScriptMap.set(execScript, inertScript);

	// redispatch the load event onto the inert script in the reframed dom
	execScript.addEventListener('load', () => {
		inertScript.dispatchEvent(new Event('load', { cancelable: false }));
	});

	// redispatch the error event onto the inert script in the reframed dom
	execScript.addEventListener('error', () => {
		inertScript.dispatchEvent(new Event('error', { cancelable: false }));
	});
}

function appendExecScript(inertScript: HTMLScriptElement, execScript: HTMLScriptElement, iframeDocument: Document) {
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

		if (node.tagName === 'BODY') {
			patchBodyEventHandlers(node, iframeDocument);
			unreachedBodies.add(node);
		}
	}
}
