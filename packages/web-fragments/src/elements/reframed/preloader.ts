import type { FragmentDocument } from './fragment-document';
import { getScriptKind, isHtmlElement, isScript } from './scripts';
import type { ScriptElement } from './scripts';

/**
 * Starts downloads of the scripts, stylesheets and images in html that the parser didn't get to yet, because it waits
 * for a script or a stylesheet. It's what the preload scanner of a browser does for a page.
 *
 * The imports of inline modules aren't preloaded, because we'd have to parse the scripts to find them. Fragments can
 * preload those with `<link rel="modulepreload">`.
 */
export class Preloader {
	readonly #fragmentDocument: FragmentDocument;
	readonly #root: ShadowRoot;
	readonly #createSource: () => { document: Document; write: (html: string) => void };
	#source: { document: Document; write: (html: string) => void; walker: TreeWalker } | undefined;
	#importMapFound = false;
	readonly #preloaded = new Set<string>();

	constructor(
		fragmentDocument: FragmentDocument,
		root: ShadowRoot,
		options: { fragmentWindow: Window; trustedHtml: (html: string) => string },
	) {
		this.#fragmentDocument = fragmentDocument;
		this.#root = root;
		this.#createSource = () => {
			const document = options.fragmentWindow.document.implementation.createHTMLDocument('');
			return { document, write: (html) => document.write(options.trustedHtml(html)) };
		};
	}

	/** Parses html in a document where nothing loads, and preloads what it finds. */
	scan(html: string) {
		if (!this.#source) {
			const source = this.#createSource();
			source.write('<!DOCTYPE html><body>');
			this.#source = { ...source, walker: source.document.createTreeWalker(source.document.body, 1) };
		}
		const { write, walker } = this.#source;
		write(html);
		while (walker.nextNode()) this.preload(walker.currentNode as Element);
	}

	preload(element: Element) {
		if (element.closest('noscript')) return;
		if (isScript(element)) {
			this.#preloadScript(element);
		} else if (isHtmlElement(element, 'link')) {
			this.#preloadStylesheet(element as HTMLLinkElement);
		} else if (isHtmlElement(element, 'img')) {
			preloadImage(element as HTMLImageElement);
		}
	}

	#preloadScript(script: ScriptElement) {
		const kind = getScriptKind(script);
		// Some browsers ignore an import map that is added after the first module started to load.
		if (kind === 'importmap') this.#importMapFound = true;
		const url = script.getAttribute('src');
		if (!url || this.#preloaded.has(url) || (kind === 'module' ? this.#importMapFound : kind !== 'classic')) return;
		if (kind === 'classic' && script.hasAttribute('nomodule')) return;
		this.#preloaded.add(url);

		const link = this.#createLink(script, kind === 'module' ? 'modulepreload' : 'preload');
		if (kind === 'classic') link.as = 'script';
		if (script.nonce) link.nonce = script.nonce;
		// Browsers download module, defer and async scripts with a low priority by default, but preloads with a high one.
		const blocksParser = kind === 'classic' && !script.hasAttribute('async') && !script.hasAttribute('defer');
		link.setAttribute('fetchpriority', script.getAttribute('fetchpriority') ?? (blocksParser ? 'auto' : 'low'));
		// Like the src of the script that runs in the iframe, the url is resolved against the iframe document.
		link.setAttribute('href', url);
		this.#fragmentDocument.insertPreload(link);
	}

	#preloadStylesheet(stylesheet: HTMLLinkElement) {
		const url = stylesheet.getAttribute('href');
		if (stylesheet.rel.toLowerCase() !== 'stylesheet' || !url || this.#preloaded.has(url)) return;
		if (stylesheet.media && !matchMedia(stylesheet.media).matches) return;
		this.#preloaded.add(url);

		// The stylesheet loads in the main document. The link is outside of the DOM that the fragment sees.
		const link = document.importNode(this.#createLink(stylesheet, 'preload'));
		link.as = 'style';
		link.setAttribute('href', url);
		const remove = () => link.remove();
		link.addEventListener('load', remove);
		link.addEventListener('error', remove);
		this.#root.prepend(link);
	}

	/** The browser reuses the download only if the element requests it in the same way. */
	#createLink(element: Element, rel: string): HTMLLinkElement {
		const link = this.#source?.document.createElement('link') ?? document.createElement('link');
		link.rel = rel;
		for (const attribute of ['crossorigin', 'integrity', 'referrerpolicy']) {
			const value = element.getAttribute(attribute);
			if (value !== null) link.setAttribute(attribute, value);
		}
		return link;
	}
}

function preloadImage(source: HTMLImageElement) {
	if (source.getAttribute('loading')?.toLowerCase() === 'lazy') return;
	const image = new Image();
	// WebKit loads an image as soon as it has a url, so it's lazy until it has all attributes.
	image.loading = 'lazy';
	const { parentElement } = source;
	if (parentElement && isHtmlElement(parentElement, 'picture')) {
		const picture = document.createElement('picture');
		for (const child of parentElement.children) {
			if (isHtmlElement(child, 'source')) picture.append(document.importNode(child));
		}
		picture.append(image);
	}
	for (const attribute of ['crossorigin', 'referrerpolicy', 'sizes', 'srcset', 'src']) {
		const value = source.getAttribute(attribute);
		if (value !== null) image.setAttribute(attribute, value);
	}
	image.removeAttribute('loading');
}
