import { onSettled } from './resource-events';
import { isHtmlElement } from './scripts';

/**
 * Checks for a stylesheet that the parser waits for before it runs a script.
 *
 * We wait for it before inserting any more html, because browsers don't delay rendering for the styles of a shadow root,
 * so the user would see unstyled content.
 */
export function isScriptBlockingStylesheet(node: Node): boolean {
	return loadsStylesheet(node) && isMediaMatching(node as HTMLLinkElement | HTMLStyleElement);
}

/** Checks for an element with a stylesheet that the browser loads, and that it fires a load or error event for. */
export function loadsStylesheet(node: Node): boolean {
	if (isHtmlElement(node, 'style')) return /@import/i.test(node.textContent!);
	if (!isHtmlElement(node, 'link')) return false;
	const link = node as HTMLLinkElement;
	const rel = link.rel.toLowerCase().split(/\s+/);
	const href = link.getAttribute('href')?.trim();
	return (
		rel.includes('stylesheet') &&
		!rel.includes('alternate') &&
		!!href &&
		URL.canParse(href, link.baseURI) &&
		!link.hasAttribute('disabled') &&
		(!link.hasAttribute('type') || link.type.trim().toLowerCase() === 'text/css')
	);
}

function isMediaMatching({ media }: HTMLLinkElement | HTMLStyleElement): boolean {
	return !media || matchMedia(media).matches;
}

/** Stylesheets that look like they're still loading, although they aren't. */
const settledStylesheets = new WeakSet<Element>();

/** Whether a stylesheet is still loading. It loads again when it's moved, for example while portaling. */
export function isStylesheetLoading(element: Element, isRelevant = isScriptBlockingStylesheet): boolean {
	if (!element.isConnected || !isRelevant(element) || settledStylesheets.has(element)) return false;
	const { sheet } = element as HTMLLinkElement | HTMLStyleElement;
	return !sheet || countMissingImports(sheet) > 0;
}

/** Counts the imports that are still loading, or that the browser doesn't load, which look the same. */
function countMissingImports(sheet: CSSStyleSheet): number {
	let count = 0;
	try {
		for (const rule of sheet.cssRules) {
			if (rule instanceof CSSImportRule) {
				count += rule.styleSheet ? countMissingImports(rule.styleSheet) : 1;
			} else if (!(rule instanceof CSSLayerStatementRule)) {
				break; // imports come first
			}
		}
	} catch {
		// the rules of a cross-origin stylesheet are private
	}
	return count;
}

/**
 * Resolves once a stylesheet loaded or failed to load, or once it isn't relevant anymore, because it was removed or
 * changed.
 *
 * @param isNew whether the stylesheet was just inserted, so that its load or error event can't have fired yet
 * @param isRelevant by default, whether scripts wait for the stylesheet
 */
export function stylesheetSettled(
	element: Element,
	{ isNew = false, isRelevant = isScriptBlockingStylesheet } = {},
): Promise<void> {
	return new Promise((resolve) => {
		const controller = new AbortController();
		const observer = new MutationObserver(() => {
			if (!element.isConnected || !isRelevant(element)) done();
		});
		let removeProbe: (() => void) | undefined;
		const done = () => {
			controller.abort();
			observer.disconnect();
			removeProbe?.();
			resolve();
		};
		const settle = () => {
			settledStylesheets.add(element);
			done();
		};
		observer.observe(nativeGetRootNode.call(element), { childList: true, subtree: true });
		observer.observe(element, { attributes: true });
		onSettled(element, (type) => (type === 'error' ? settle() : done()), controller);

		if (!isNew) {
			removeProbe = loadAgain(element, (type, copy) => {
				const { sheet } = element as HTMLLinkElement | HTMLStyleElement;
				const isSame = !!sheet && !!copy.sheet && countMissingImports(sheet) <= countMissingImports(copy.sheet);
				// the event of the element itself can come right after the one of the copy
				if (type === 'error' || isSame) setTimeout(settle);
			});
		}
	});
}

/**
 * Loads a stylesheet again where its styles don't apply. There is no other way to tell a stylesheet that failed to load
 * from one that is still loading, and if it's loading, then this uses the same request.
 */
function loadAgain(
	element: Element,
	onSettled: (type: string, copy: HTMLLinkElement | HTMLStyleElement) => void,
): () => void {
	const host = document.createElement('wf-stylesheet');
	host.hidden = true;
	const copy = document.importNode(element, true) as HTMLLinkElement | HTMLStyleElement;
	for (const name of copy.getAttributeNames()) if (name.startsWith('on')) copy.removeAttribute(name);
	for (const type of ['load', 'error']) nativeAddEventListener.call(copy, type, () => onSettled(type, copy));
	host.attachShadow({ mode: 'closed' }).append(copy);
	(nativeGetRootNode.call(element) as ShadowRoot).prepend(host);
	return () => host.remove();
}

const nativeGetRootNode = Node.prototype.getRootNode;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
