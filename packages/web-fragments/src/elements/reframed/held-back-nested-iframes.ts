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
	for (const { name, value } of attributes) {
		if (name !== 'onload') iframe.setAttribute(name, value);
	}
}

/**
 * The nested iframes that were held back and haven't loaded yet. Unlike for other iframes, we know this also for those
 * that show a cross-origin page. A named iframe can be outside of the shadow root, see nested-iframes.ts.
 */
export function getLoadingHeldBackNestedIframes(root: ShadowRoot): HTMLIFrameElement[] {
	return [...(loadingNestedIframes.get(root) ?? [])].filter((iframe) => iframe.isConnected);
}

/**
 * Waits until the nested iframes that were just parsed can be loaded. Chromium loads an empty page into an iframe one
 * task after it was parsed without a url, which cancels the load of a url that it's given before.
 */
export async function nestedIframesReadyToLoad() {
	if (document.readyState === 'loading') await new Promise((resolve) => setTimeout(resolve));
}

/**
 * Loads the held back nested iframes that arrive after the fragment's scripts were looked for. Scripts that arrive that
 * late never run (https://github.com/web-fragments/web-fragments/issues/535), so there is nothing to wait for.
 */
export function loadLateNestedIframes(root: ShadowRoot, load: (iframe: HTMLIFrameElement) => void) {
	const loadAll = async () => {
		await nestedIframesReadyToLoad();
		[...root.querySelectorAll('iframe')].filter(isHeldBackNestedIframe).forEach(load);
	};

	void loadAll();
	if (document.readyState !== 'loading') return;

	const observer = new MutationObserver(() => void loadAll());
	observer.observe(root, { childList: true, subtree: true });
	document.addEventListener(
		'DOMContentLoaded',
		() => {
			void loadAll();
			observer.disconnect();
		},
		{ once: true },
	);
}
