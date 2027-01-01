/**
 * The browser loads an iframe only once the parser-blocking scripts above it have run, so these can listen for the
 * iframe's first message. In a pierced fragment those scripts run late, after its html is parsed. The gateway therefore
 * holds back the nested iframes below them: it moves `src` and `srcdoc` to these attributes (see
 * neutralizeScriptAndLinkTags() in the gateway), and reframed puts them back when it's the iframe's turn. It does the same
 * with `onload`, which would otherwise also run for the empty page that the iframe shows until then.
 */
const heldBackAttributes = [
	['data-inert-onload', 'onload'],
	['data-inert-srcdoc', 'srcdoc'],
	['data-inert-src', 'src'],
] as const;

export const heldBackNestedIframeSelector = 'iframe[data-inert-srcdoc],iframe[data-inert-src]';

/**
 * How long the fragment's load event waits for a nested iframe, in milliseconds. In a document, a download, a 204
 * response or a refused connection don't hold up the load event. A page can't tell these apart from an iframe that is
 * still loading, because browsers don't fire an event for all of them.
 */
const maxLoadDelay = 10_000;

const loadingNestedIframes = new WeakMap<ShadowRoot, Promise<void>[]>();

/**
 * Loads a nested iframe that the gateway held back. The fragment's load event waits for it, see
 * `heldBackNestedIframesLoaded()`.
 */
export function loadHeldBackNestedIframe(iframe: HTMLIFrameElement, root: ShadowRoot) {
	// a script that already ran may have given the iframe something else to load
	const isLoadedByScript = iframe.hasAttribute('src') || iframe.hasAttribute('srcdoc');
	const attributes = heldBackAttributes.flatMap(([inertName, name]) => {
		const value = iframe.getAttribute(inertName);
		iframe.removeAttribute(inertName);
		return value === null ? [] : [{ name, value }];
	});
	for (const { name, value } of attributes) {
		if (name === 'onload' || !isLoadedByScript) iframe.setAttribute(name, value);
	}
	if (isLoadedByScript || attributes.length === 0) return;

	// like in a document, an iframe with loading="lazy" doesn't delay the load event
	if (iframe.isConnected && iframe.loading !== 'lazy' && loadsDocument(iframe)) {
		const loading = loadingNestedIframes.get(root) ?? [];
		loading.push(loadedOrRemoved(iframe, root));
		loadingNestedIframes.set(root, loading);
	}
}

/**
 * Whether an iframe loads a document that we can wait for. One with a `javascript:` url often has no load event, because
 * most of these urls return nothing.
 */
function loadsDocument(iframe: HTMLIFrameElement): boolean {
	return iframe.hasAttribute('srcdoc') || /^(https?|blob|data):/.test(iframe.src);
}

/**
 * Waits until the nested iframes that were just parsed can be loaded. Chromium loads an empty page into an iframe one
 * task after it was parsed without a url, which cancels the load of a url that it's given before.
 */
export async function nestedIframesReadyToLoad() {
	if (document.readyState === 'loading') await new Promise((resolve) => setTimeout(resolve));
}

function loadedOrRemoved(iframe: HTMLIFrameElement, root: ShadowRoot): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timeout);
			observer.disconnect();
			iframe.removeEventListener('load', done);
			resolve();
		};
		const timeout = setTimeout(done, maxLoadDelay);
		// a fragment that is moved with replaceChildren() disconnects the iframe only for a moment
		const observer = new MutationObserver(() => {
			if (!iframe.isConnected) done();
		});
		// a named iframe can be outside of the shadow root, see nested-iframes.ts
		for (const node of new Set([root, iframe.getRootNode()]))
			observer.observe(node, { childList: true, subtree: true });
		iframe.addEventListener('load', done);
	});
}

/** Resolves once the nested iframes that were held back have loaded, or the fragment is destroyed. */
export async function heldBackNestedIframesLoaded(root: ShadowRoot, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	const destroyed = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
	await Promise.race([destroyed, Promise.all(loadingNestedIframes.get(root) ?? [])]);
}

/**
 * Loads the held back nested iframes that stream in after reframed looked for them. Scripts that arrive that late never
 * run (https://github.com/web-fragments/web-fragments/issues/535), so there is nothing that they have to wait for.
 */
export function loadLateNestedIframes(root: ShadowRoot) {
	const loadAll = async () => {
		await nestedIframesReadyToLoad();
		root
			.querySelectorAll<HTMLIFrameElement>(heldBackNestedIframeSelector)
			.forEach((iframe) => loadHeldBackNestedIframe(iframe, root));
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
