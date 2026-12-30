import type { FragmentDocument } from './fragment-document';
import { getLoadingHeldBackNestedIframes } from './held-back-nested-iframes';
import { reframedMetadataSymbol, type ReframedShadowRoot } from './reframed';
import { onSettled } from './resource-events';
import { isHtmlElement, isScript, nativeAppendChild } from './scripts';
import { isStylesheetLoading, loadsStylesheet, stylesheetSettled } from './stylesheets';

/**
 * Makes the load event of the fragment's window wait for the images, stylesheets and iframes in the fragment's DOM.
 *
 * The browser fires the event once everything in the iframe's document has loaded, but these are in the main document.
 * An iframe whose document is still open keeps the event of its parent from firing, so the event and `readyState` stay
 * the browser's own. We need it only if something is still loading.
 *
 * Must be called right before the parser of the iframe's document is closed.
 */
export function delayLoadEvent(
	{ window, document, hasDeferredScripts }: Pick<FragmentDocument, 'window' | 'document' | 'hasDeferredScripts'>,
	root: ShadowRoot,
	signal: AbortSignal,
) {
	const createBlocker = () => {
		const createElement = window.Document.prototype.createElement;
		// Iframes in a shadow root aren't in `window.frames`, where the fragment's code would find the blocker.
		const host = createElement.call(document, 'div');
		const blocker = createElement.call(document, 'iframe') as HTMLIFrameElement;
		nativeAppendChild.call(nativeAttachShadow.call(host, { mode: 'closed' }), blocker);
		nativeAppendChild.call(getNativeDocumentElement.call(document)!, host);
		// close the same document that was opened, even if the iframe is gone
		const blockerDocument = blocker.contentDocument!;
		blockerDocument.open();
		return () => {
			// Firefox fires the load event during the removal, and counts the blocker as a frame then, so remove it afterwards.
			nativeAddEventListener.call(window, 'load', () => host.remove(), { once: true });
			blockerDocument.close();
		};
	};
	// WebKit ignores a blocker that is created after an external module ran.
	const canBeLate = isWebKit && hasDeferredScripts;
	let removeBlocker = canBeLate || getLoadingElements(root).length ? createBlocker() : undefined;

	const images = new WeakSet<Element>();
	const getElements = () => {
		const elements = getLoadingElements(root);
		// WebKit doesn't wait for what the last image's own load handler loads.
		return isWebKit ? elements.filter((element) => !images.has(element)) : elements;
	};
	const metadata = (root as Partial<ReframedShadowRoot>)[reframedMetadataSymbol];
	const frameTimeout = metadata?.nestedIframeLoadTimeout ?? DEFAULT_FRAME_TIMEOUT;
	let isWaiting = false;
	const waitForElements = async () => {
		if (isWaiting) return;
		isWaiting = true;
		// what loads can insert something else that loads
		for (let elements = getElements(); elements.length && !signal.aborted; elements = getElements()) {
			removeBlocker ??= createBlocker();
			for (const element of elements) if (isHtmlElement(element, 'img')) images.add(element);
			await Promise.all(elements.map((element) => elementSettled(element, frameTimeout)));
		}
		removeBlocker?.();
		removeBlocker = undefined;
		isWaiting = false;
	};

	let isParsed = false;
	const onDomContentLoaded = () => {
		if (isParsed) return;
		isParsed = true;
		void waitForElements();
		// An async script, or one that a script inserted, can insert something that loads.
		const onSettled = ({ target }: Event) => {
			if (isScript(target as Node) && document.readyState !== 'complete') void waitForElements();
		};
		for (const type of ['load', 'error']) {
			nativeAddEventListener.call(document, type, onSettled, { capture: true, signal });
		}
	};
	nativeAddEventListener.call(window, 'DOMContentLoaded', onDomContentLoaded, { once: true });
	// A listener of the page can stop the event before it gets there.
	const onCapture = () => setTimeout(onDomContentLoaded);
	nativeAddEventListener.call(window, 'DOMContentLoaded', onCapture, { capture: true, once: true });
}

// Unlike the user agent string, users can't change this.
const isWebKit = CSS.supports('-webkit-hyphens', 'none');

const getNativeDocumentElement = Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement')!.get!;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
const nativeAttachShadow = Element.prototype.attachShadow;

/**
 * Remembers which images in the fragment's DOM have fired their load or error event, because `complete` is true a bit
 * earlier. Must be called before the fragment's html is parsed.
 */
export function trackImages(root: ShadowRoot, signal: AbortSignal) {
	const onSettled = ({ target }: Event) => {
		if (isHtmlElement(target as Node, 'img')) settledElements.add(target as Element);
	};
	for (const type of ['load', 'error']) nativeAddEventListener.call(root, type, onSettled, { capture: true, signal });
	for (const image of root.querySelectorAll('img')) if (image.complete) settledElements.add(image);
}

/** The images and iframes that loaded or failed to load, or that we don't wait for anymore. */
const settledElements = new WeakSet<Element>();

function getLoadingElements(root: ShadowRoot): Element[] {
	const heldBackIframes = new Set<Element>(getLoadingHeldBackNestedIframes(root));
	const elements = root.querySelectorAll('img,link[rel~=stylesheet i],style,iframe');
	return [...new Set([...elements, ...heldBackIframes])].filter((element) => {
		if (isStylesheet(element)) return isStylesheetLoading(element, loadsStylesheet);
		const isSettled = settledElements.has(element);
		if (element.localName === 'iframe') {
			const iframe = element as HTMLIFrameElement;
			// like in a document, an iframe with loading="lazy" doesn't delay the load event
			if (isSettled || iframe.loading === 'lazy' || !loadsDocument(iframe)) return false;
			return heldBackIframes.has(iframe) || isFrameLoading(iframe);
		}
		const { complete, currentSrc, loading } = element as HTMLImageElement;
		return loading !== 'lazy' && (!complete || (!isSettled && !!currentSrc));
	});
}

function isStylesheet({ localName }: Element): boolean {
	return localName === 'link' || localName === 'style';
}

/**
 * Whether an iframe loads a document that we can wait for. Other urls, such as about:blank, load right away or not at all.
 * An iframe with a `javascript:` url often has no load event, because most return nothing.
 */
function loadsDocument(frame: HTMLIFrameElement): boolean {
	return frame.hasAttribute('srcdoc') || (!!frame.getAttribute('src') && /^(https?|blob|data):/.test(frame.src));
}

/** Whether an iframe is still loading. We can't know that once it shows a cross-origin document, so we don't wait then. */
function isFrameLoading(frame: HTMLIFrameElement): boolean {
	const contentDocument = getContentDocument(frame);
	return !!contentDocument && (contentDocument.readyState !== 'complete' || contentDocument.URL === 'about:blank');
}

/** Like `frame.contentDocument`, which reports an error to the page in WebKit if the document is cross-origin. */
function getContentDocument(frame: HTMLIFrameElement): Document | undefined {
	try {
		return frame.contentWindow?.document;
	} catch {
		return undefined;
	}
}

/**
 * How long to wait for an iframe by default, in milliseconds. Nothing tells us that it won't load, for example because
 * its response is a download or has no content, and app shells wait for the load event of the fragment, for example to
 * hide a spinner.
 */
const DEFAULT_FRAME_TIMEOUT = 10_000;

/** The longest delay that setTimeout() supports, almost 25 days. It fires right away for longer ones. */
const MAX_TIMEOUT = 2 ** 31 - 1;

/** How long to wait for the event of an image that has loaded already, in milliseconds. */
const EVENT_TIMEOUT = 10;

/** Resolves once an element loaded, failed to load, or was removed. */
function elementSettled(element: Element, frameTimeout: number): Promise<void> {
	if (isStylesheet(element)) return stylesheetSettled(element, { isRelevant: loadsStylesheet });
	return new Promise((resolve) => {
		const controller = new AbortController();
		const done = () => {
			controller.abort();
			clearTimeout(timer);
			settledElements.add(element);
			resolve();
		};
		onSettled(element, done, controller);
		const startTimer = () => {
			if (element.localName === 'iframe') {
				return frameTimeout > MAX_TIMEOUT ? undefined : setTimeout(done, frameTimeout);
			}
			const image = element as HTMLImageElement;
			// `complete` is also true without these attributes, while the image of a `<source>` loads.
			if (image.complete && (image.hasAttribute('src') || image.hasAttribute('srcset'))) {
				return setTimeout(done, EVENT_TIMEOUT);
			}
			// There is no event if a script removes the url.
			return setInterval(() => image.complete && !image.currentSrc && done(), 100);
		};
		const timer = startTimer();
	});
}
