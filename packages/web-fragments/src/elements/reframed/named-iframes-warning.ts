import { reframedMetadataSymbol, type ReframedShadowRoot } from './reframed';

/**
 * Warns once per fragment when a fragment that didn't set `exportNamedIframes` loads a named cross-origin iframe.
 *
 * Browsers leave iframes in a shadow root out of the page's `window.frames`, so third-party scripts that look their iframes up by
 * name, such as Stripe.js, fail inside a fragment unless it opts in. They usually fail with an error that doesn't point
 * to Web Fragments (Stripe.js: "Element didn't mount normally."), so we point it out.
 *
 * The `load` event of an iframe doesn't bubble, but it passes through the fragment's shadow root in the capture phase,
 * so one listener sees every iframe in the fragment, including one that got its name after it was inserted, without
 * any work when nodes are inserted.
 */
export function warnAboutNamedIframes(root: ReframedShadowRoot, fragmentId: string, signal: AbortSignal) {
	const onLoad = (event: Event) => {
		const iframe = event.target as HTMLIFrameElement;
		if (iframe.nodeName !== 'IFRAME' || !iframe.name) return;
		// true: the iframes are exposed; false: the fragment's author knows its iframes don't need it
		if (root[reframedMetadataSymbol].exportNamedIframes !== undefined) return;

		let origin: string;
		try {
			origin = new URL(iframe.src, document.baseURI).origin;
		} catch {
			return;
		}
		// same-origin and srcdoc iframes ("null" origin) can be reached and patched, so they aren't the problem
		if (origin === location.origin || origin === 'null') return;

		root.removeEventListener('load', onLoad, { capture: true });
		console.warn(
			`web-fragments: fragment "${fragmentId}" loaded the cross-origin iframe "${iframe.name}" (${origin}). ` +
				`Iframes inside a fragment aren't in the window.frames of the page, so third-party scripts that look up their iframes by name, ` +
				`such as Stripe.js, can fail. If this iframe doesn't work, set exportNamedIframes: true in the fragment's ` +
				`registerFragment() config, or set it to false to silence this warning. ` +
				`See https://web-fragments.dev/documentation/reframing#iframes-inside-a-fragment`,
		);
	};
	root.addEventListener('load', onLoad, { capture: true, signal });
}
