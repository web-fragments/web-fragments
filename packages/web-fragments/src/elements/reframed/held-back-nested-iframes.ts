/**
 * The browser loads an iframe only once the parser-blocking scripts above it have run, so these can listen for the
 * iframe's first message. In a pierced fragment those scripts run late, after the browser has parsed their html. The
 * gateway therefore holds back the nested iframes below them: it moves `src` and `srcdoc` to these attributes (see
 * neutralizeScriptAndLinkTags() in the gateway), and reframed puts them back when it's the iframe's turn. It does the same
 * with `onload`, which would otherwise also run for the empty page that the iframe shows until then.
 */
const heldBackAttributes = [
	['data-inert-onload', 'onload'],
	['data-inert-srcdoc', 'srcdoc'],
	['data-inert-src', 'src'],
] as const;

// captured before the main window prototypes are patched, because this isn't something that the fragment does
const { insertBefore, removeChild } = Node.prototype;

const loadingNestedIframes = new WeakMap<ShadowRoot, Set<HTMLIFrameElement>>();

export function isHeldBackNestedIframe(element: Element): element is HTMLIFrameElement {
	return element.localName === 'iframe' && heldBackAttributes.some(([inertName]) => element.hasAttribute(inertName));
}

/** Loads a nested iframe that the gateway held back. */
export function loadHeldBackNestedIframe(iframe: HTMLIFrameElement, root: ShadowRoot) {
	// a script that already ran may have given the iframe something else to load
	const isLoadedByScript = iframe.hasAttribute('src') || iframe.hasAttribute('srcdoc');
	const attributes = heldBackAttributes.flatMap(([inertName, name]) => {
		const value = iframe.getAttribute(inertName);
		iframe.removeAttribute(inertName);
		return value === null ? [] : [{ name, value }];
	});
	for (const { name, value } of attributes) {
		if (name === 'onload') iframe.setAttribute(name, value);
	}
	if (isLoadedByScript || attributes.length === 0) return;

	const loading = loadingNestedIframes.get(root) ?? new Set();
	loadingNestedIframes.set(root, loading.add(iframe));
	iframe.addEventListener('load', () => loading.delete(iframe), { once: true });

	// Insert the iframe again, so that it's as new as if the browser had just parsed it. By now, it may have loaded an empty
	// page, because it had no url. Then the browser wouldn't keep what the next script sets on its window, such as an event
	// handler, when it loads the real page. Or Chromium may be about to load the empty page, which would cancel the real one.
	const parent = iframe.parentNode;
	const nextSibling = iframe.nextSibling;
	if (parent) removeChild.call(parent, iframe);
	for (const { name, value } of attributes) {
		if (name !== 'onload') iframe.setAttribute(name, value);
	}
	if (parent) insertBefore.call(parent, iframe, nextSibling);
}

/**
 * The nested iframes that were held back and haven't loaded yet. Unlike for other iframes, we know this also for those
 * that show a cross-origin page. A named iframe can be outside of the shadow root, see nested-iframes.ts.
 */
export function getLoadingHeldBackNestedIframes(root: ShadowRoot): HTMLIFrameElement[] {
	return [...(loadingNestedIframes.get(root) ?? [])].filter((iframe) => iframe.isConnected);
}
