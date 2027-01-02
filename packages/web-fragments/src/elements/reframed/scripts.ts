/**
 * Helpers that classify, copy and neutralize script elements. See SCRIPT-EXECUTION.md.
 */

export type ScriptElement = HTMLScriptElement | SVGScriptElement;

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';

/**
 * Checks for a script element. `instanceof` is false for elements of another realm, and misses svg scripts.
 */
export function isScript(node: Node): node is ScriptElement {
	const { localName, namespaceURI } = node as Element;
	return localName === 'script' && (namespaceURI === HTML_NAMESPACE || namespaceURI === SVG_NAMESPACE);
}

export function isElement(node: Node): node is Element {
	return node.nodeType === 1;
}

export function isHtmlElement(node: Node, localName: string): node is HTMLElement {
	return (node as Element).localName === localName && (node as Element).namespaceURI === HTML_NAMESPACE;
}

/**
 * The url of an external script, or null for an inline script. An empty url makes the script external too.
 */
export function getScriptUrl(script: ScriptElement): string | null {
	return script.namespaceURI === SVG_NAMESPACE
		? (script.getAttribute('href') ?? script.getAttributeNS(XLINK_NAMESPACE, 'href'))
		: script.getAttribute('src');
}

/**
 * The browser starts an inline script without text only once it gets text or a url.
 */
export function isEmptyScript(script: ScriptElement): boolean {
	return getScriptUrl(script) === null && !getScriptText(script);
}

/** Whether the parser waits until an external script ran. */
export function isParserBlocking(script: ScriptElement): boolean {
	return (
		getScriptUrl(script) !== null &&
		getScriptKind(script) === 'classic' &&
		!script.hasAttribute('async') &&
		!script.hasAttribute('defer')
	);
}

/** The child text content, which is what the browser runs. */
export function getScriptText(script: ScriptElement): string {
	let text = '';
	for (let child = script.firstChild; child; child = child.nextSibling) {
		if (child.nodeType === 3 || child.nodeType === 4) text += (child as Text).data;
	}
	return text;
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
export function getScriptKind(script: ScriptElement): 'classic' | 'module' | 'importmap' | 'speculationrules' | null {
	const type = script.getAttribute('type');
	const language = script.getAttribute('language');

	if (type === '' || (type === null && !language)) return 'classic';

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
 * Checks for a script that a browser could run. This includes scripts with whitespace around a type such as `module`,
 * which browsers that don't implement https://github.com/whatwg/html/pull/13031 yet (Firefox) run. The browser gets the
 * last word, because it's the browser that runs our copy of the script, or doesn't.
 */
export function canRun(script: ScriptElement): boolean {
	return (
		getScriptKind(script) !== null ||
		/^(module|importmap|speculationrules)$/i.test(stripAsciiWhitespace(script.getAttribute('type') ?? ''))
	);
}

/**
 * Strips the whitespace that the HTML spec ignores around some attributes of a script, which is less than `trim()` strips:
 * https://infra.spec.whatwg.org/#strip-leading-and-trailing-ascii-whitespace
 */
function stripAsciiWhitespace(value: string): string {
	return value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
}

/**
 * The attributes that decide whether and how the browser loads and runs a script. The copies that run in the iframe get
 * only these. An `id` would make the copy a property of the fragment's window, and `onload` would run twice.
 */
const SCRIPT_ATTRIBUTES = new Set([
	'async',
	'attributionsrc',
	'blocking',
	'charset',
	'crossorigin',
	'defer',
	'event',
	'fetchpriority',
	'for',
	'href',
	'integrity',
	'language',
	'nomodule',
	'nonce',
	'referrerpolicy',
	'src',
	'type',
	'xlink:href',
]);

/**
 * Returns html from which the parser creates a script that runs exactly like this one: its start tag with the text, and
 * its end tag.
 */
export function serializeScript(script: ScriptElement): { startTag: string; endTag: string } {
	let attributes = '';
	for (const { name, value } of script.attributes) {
		if (SCRIPT_ATTRIBUTES.has(name) && name !== 'nonce') attributes += ` ${name}="${escapeHtml(value)}"`;
	}
	// Browsers hide the nonce attribute of connected elements, so read the property.
	if (script.nonce) attributes += ` nonce="${escapeHtml(script.nonce)}"`;

	if (hasDanglingMarkup(script)) attributes += ' data-markup="<script"';

	const text = getScriptText(script);
	return script.namespaceURI === SVG_NAMESPACE
		? { startTag: `<svg><script${attributes}>${escapeHtml(text)}`, endTag: '</script></svg>' }
		: { startTag: `<script${attributes}>${text}`, endTag: '</script>' };
}

/**
 * Browsers ignore the nonce of a script with html in its attributes, because the script could have swallowed the start tag
 * of another one after an injected `<script `: https://w3c.github.io/webappsec-csp/#is-element-nonceable
 */
function hasDanglingMarkup(script: ScriptElement): boolean {
	return [...script.attributes].some(({ name, value }) => /<(script|style)/i.test(`${name} ${value}`));
}

export function escapeHtml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Makes the attributes, properties and text of a copy the same as those of the script it was copied from.
 */
export function updateScriptCopy(copy: ScriptElement, script: ScriptElement) {
	updateScriptAttributes(copy, script);
	const text = getScriptText(script);
	if (getScriptText(copy) !== text) {
		while (copy.firstChild) nativeRemoveChild.call(copy, copy.firstChild);
		nativeAppendChild.call(copy, document.createTextNode(text));
	}
}

export function updateScriptAttributes(copy: ScriptElement, script: ScriptElement) {
	for (const { name, namespaceURI } of [...copy.attributes, ...script.attributes]) {
		updateScriptAttribute(copy, script, name, namespaceURI);
	}
	if (script.nonce) copy.nonce = script.nonce;
	if (hasDanglingMarkup(script)) nativeSetAttribute.call(copy, 'data-markup', '<script');
	// Scripts created by code are async unless the code set `async` to false, which no attribute shows.
	if ((script as HTMLScriptElement).async === false) (copy as HTMLScriptElement).async = false;
}

export function updateScriptAttribute(
	copy: ScriptElement,
	script: ScriptElement,
	name: string,
	namespace: string | null,
) {
	const value = SCRIPT_ATTRIBUTES.has(name) ? script.getAttribute(name) : null;
	if (name === 'nonce') return;
	if (value === null) nativeRemoveAttribute.call(copy, name);
	else if (nativeGetAttribute.call(copy, name) !== value) nativeSetAttributeNS.call(copy, namespace, name, value);
}

/**
 * A document without a browsing context, so scripting is disabled in it.
 *
 * The browser marks a script as "already started" when the script is connected to a document, even when scripting is
 * disabled there, and then never runs it again: https://html.spec.whatwg.org/#prepare-the-script-element
 */
const scriptlessDocument = document.implementation.createHTMLDocument('');
// captured before the main window prototypes are patched, so moving a script doesn't go through the patches
export const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
export const nativeImportNode = Document.prototype.importNode as <T extends Node>(
	this: Document,
	node: T,
	deep?: boolean,
) => T;
// The patched methods of the fragment's document are on its prototype, so create elements in its document with these.
export const nativeCreateElement: (this: Document, localName: string) => HTMLElement = Document.prototype.createElement;
export const nativeCreateElementNS: (this: Document, namespace: string | null, qualifiedName: string) => Element =
	Document.prototype.createElementNS;
export const nativeSetAttribute = Element.prototype.setAttribute;
export const nativeRemoveAttribute = Element.prototype.removeAttribute;
export const nativeSetAttributeNode = Element.prototype.setAttributeNode;
const nativeGetAttribute = Element.prototype.getAttribute;
const nativeSetAttributeNS = Element.prototype.setAttributeNS;
export const nativeAppendChild = Node.prototype.appendChild;
export const nativeInsertBefore = Node.prototype.insertBefore;
export const nativeRemoveChild = Node.prototype.removeChild;

/**
 * Marks a script as "already started", so the browser never runs it, wherever it is inserted later.
 *
 * The script is connected to a scriptless document for a moment and then put back where it was. An inline script
 * without text gets a placeholder text for that moment, as the browser starts only scripts with text or a url.
 */
export function markScriptAsStarted(script: ScriptElement) {
	const parent = script.parentNode;
	const nextSibling = script.nextSibling;
	const placeholder = isEmptyScript(script) ? document.createTextNode('//') : null;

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
