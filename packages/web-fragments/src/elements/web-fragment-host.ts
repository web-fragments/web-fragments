import { isBoundFragment } from '../is-bound-fragment';
import { reframed, reattachNestedIframes } from './reframed/reframed';
import type { UnboundNavigation } from './reframed/unbound-history';
import { assert } from './reframed/utils/assert';
import { WF_DOCUMENT_STYLES } from './default-styles';

/**
 * Key of the promise that settles once the fragment in a `<web-fragment-host>` finished loading or failed to load.
 *
 * `<web-fragment>` uses it to dispatch its `load` and `error` events. It's not exported from the package.
 */
export const fragmentLoaded = Symbol('web-fragments:loaded');

/**
 * Key of the navigation that an unbound fragment left its previous `<web-fragment-host>` with, if there was one.
 */
export const fragmentNavigation = Symbol('web-fragments:navigation');

/**
 * Key of the callbacks for when an unbound fragment leaves its document. `<web-fragment>` sets them.
 */
export const fragmentNavigationObserver = Symbol('web-fragments:navigation-observer');

export class WebFragmentHost extends HTMLElement {
	[fragmentNavigation]?: UnboundNavigation;
	[fragmentNavigationObserver]?: {
		/** The fragment's new page has to be loaded in a new `<web-fragment-host>`. */
		navigated(navigation: UnboundNavigation): void;
		/** The new page can't be shown as this fragment. */
		failed(error: Error): void;
	};
	#iframe: HTMLIFrameElement | undefined;
	#ready: Promise<void> | undefined;
	#loaded = Promise.withResolvers<void>();
	#abort: (() => void) | undefined;
	isInitialized = false;
	isPortaling = false;

	constructor() {
		super();
		// Whoever reads [fragmentLoaded] reports the outcome; a host that is never adopted by a <web-fragment> has no one
		// to report a failure to, so it must not surface as an unhandled rejection.
		this.#loaded.promise.catch(() => {});
	}

	get [fragmentLoaded](): Promise<void> {
		return this.#loaded.promise;
	}

	async connectedCallback() {
		/**
		 * Because we move the entire fragment host to the web fragment,
		 * we don't need to run this connectedCallback again. Only run once the first time the element is added to the document.
		 */
		if (!this.isInitialized) {
			this.isInitialized = true;

			const fragmentId = this.getAttribute('fragment-id');
			const fragmentSrc = this.getAttribute('src') ? this.getAttribute('src') : null;
			const locationSrc = location.pathname + location.search;

			if (!fragmentId) {
				throw new Error('The <web-fragment-host> is missing fragment-id attribute!');
			}

			const pierced = this.shadowRoot !== null;

			/**
			 * The main purpose of wfDocumentElement is to act as a dedicated EventTarget within the DOM tree for all listeners that were meant to be registered on a Document object.
			 */
			let wfDocumentElement: HTMLElement;
			let reframedShadowRoot: ShadowRoot;

			if (!pierced) {
				wfDocumentElement = document.createElement('wf-document');
				reframedShadowRoot = this.attachShadow({ mode: 'open' });
				const wfStyleSheet = document.createElement('style');
				wfStyleSheet.textContent = WF_DOCUMENT_STYLES;
				reframedShadowRoot.appendChild(wfStyleSheet);
				reframedShadowRoot.appendChild(wfDocumentElement);
			} else {
				reframedShadowRoot = this.shadowRoot;
				wfDocumentElement = reframedShadowRoot.querySelector('wf-document')!;

				if (!wfDocumentElement) {
					throw new Error(`Can't find <wf-document> in the shadow root of <web-fragment-host>!`);
				}
			}

			const { iframe, ready, loaded, abort } = reframed(fragmentSrc ?? locationSrc, {
				pierced,
				shadowRoot: reframedShadowRoot,
				wfDocumentElement: wfDocumentElement,
				headers: {
					'X-Web-Fragment-Id': fragmentId,
					// TODO: rename to X-Web-Fragment-Mode
					'x-fragment-mode': 'embedded',
				},
				bound: isBoundFragment(this),
				name: fragmentId,
				// set by the gateway in a pierced fragment, see exportNamedIframes in the fragment's config
				exportNamedIframes: parseBooleanAttribute(this.getAttribute('export-named-iframes')),
				navigation: this[fragmentNavigation],
				onNavigated: (navigation) => this[fragmentNavigationObserver]?.navigated(navigation),
				onNavigationFailed: (error) => this[fragmentNavigationObserver]?.failed(error),
			});

			this.#iframe = iframe;
			this.#ready = ready;
			this.#abort = abort;
			loaded.then(this.#loaded.resolve, this.#loaded.reject);
		}
	}

	async disconnectedCallback() {
		if (this.isPortaling) {
			this.isPortaling = false;
			return;
		}

		// Remove any listeners the fragment registered on the host context before tearing down the iframe.
		this.#abort?.();
		this.#abort = undefined;

		if (this.#iframe) {
			this.#iframe.remove();
			this.#iframe = undefined;
		}
	}

	async connectedMoveCallback() {
		if (this.isPortaling) {
			this.isPortaling = false;
			return;
		}
	}

	async portalHost(targetShadowRoot: ShadowRoot) {
		// Wait until reframed() has signaled that the new iframe context is ready.
		await this.#ready;

		// Preserve the existing stylesheets to avoid a FOUC when reinserting this element into the DOM
		const cleanupStyleSheetsAfterPortaling = this.#preserveStylesheets();

		// The fragment's scripts run in the iframe, some of them possibly only later, and reframed marked the original
		// script elements in the shadow root as already started, so the browser doesn't run them when they are inserted
		// again. Keep them inert while moving <web-fragment-host> into <web-fragment> anyway, as a second line of defense
		// for scripts that couldn't be marked: replaceChildren() re-inserts them, and Firefox (144+) runs such scripts
		// even when they are moved with moveBefore().
		this.#neutralizeScriptTags();

		if (targetShadowRoot.moveBefore) {
			this.isPortaling = true;
			targetShadowRoot.moveBefore(this, null);
			reattachNestedIframes(this.shadowRoot!);
			cleanupStyleSheetsAfterPortaling();
			this.#restoreScriptTags();
			this.removeAttribute('data-piercing');
			return;
		}

		const activeElement = this.shadowRoot?.activeElement;
		const selectionRange = this.#getSelectionRange();

		// Move <web-fragment-host> into <web-fragment> and set a flag to return early in the disconnectedCallback
		this.isPortaling = true;
		targetShadowRoot.replaceChildren(this);
		reattachNestedIframes(this.shadowRoot!);
		cleanupStyleSheetsAfterPortaling();

		// Restore focus to any element that was previously focused inside the shadow root
		if (activeElement) {
			(activeElement as HTMLElement).focus();
		}

		if (selectionRange) {
			this.#setSelectionRange(selectionRange);
		}

		// Restore the initial type attributes of the script tags
		this.#restoreScriptTags();
		this.removeAttribute('data-piercing');
	}

	// A best-effort attempt at avoiding a FOUC.
	//
	// Teleporting the web-fragment-host into the web-fragment requires removing then re-inserting the node from the document,
	// which causes the browser to perform all of the steps for node removal and insertion respectively,
	// namely unloading styles and (potentially asynchronously) reloading them. We can mostly mitigate the FOUC
	// by copying all of the loaded style rules into Constructed Stylesheets and attaching them to the shadow root
	// so they're synchronously available.
	//
	// There are major caveats with with this approach, however. Constructed Stylesheets don't allow `@import` rules,
	// and cross-origin imported stylesheets don't allow introspection of their CSS rules, so these aren't copyable.
	// Secondly, `adoptedStylesheets` take precedence over normal stylesheets so we have the potential to overshadow
	// style rules that get added after we've preserved the existing styles.
	//
	// Until we have the ability to perform atomic move operations in the DOM (https://github.com/whatwg/dom/issues/1255)
	// this is probably the best way we can deal with the FOUC.
	#preserveStylesheets() {
		const clonedInlineSheets: CSSStyleSheet[] = [];
		const clonedExternalSheets: CSSStyleSheet[] = [];
		const sheetToOwnerNodeMap = new Map<CSSStyleSheet, HTMLStyleElement | HTMLLinkElement>();

		for (const originalSheet of this.shadowRoot!.styleSheets) {
			const clonedSheet = new CSSStyleSheet({
				media: originalSheet.media.mediaText,
				disabled: originalSheet.disabled,
			});

			// CSSStyleSheet.insertRule() prepends CSS rules to the top of the stylesheet by default.
			// We need to set the index to sheet.cssRules.length in order to append the rule and maintain specificity.
			for (const rule of originalSheet.cssRules) {
				// @import directives are not allowed in Constructed Stylesheets
				if (!(rule instanceof CSSImportRule)) {
					try {
						clonedSheet.insertRule(rule.cssText, clonedSheet.cssRules.length);
					} catch (e: any) {
						// let's log if this is not a security error
						// security error is usually cors related errors — most likely due to 3rd party fonts
						// see: https://stackoverflow.com/questions/49993633/uncaught-domexception-failed-to-read-the-cssrules-property
						if (e.name !== 'SecurityError') {
							console.debug(e);
						}
					}
				}
			}

			redirectSheetMutations(originalSheet, clonedSheet);

			if (originalSheet.ownerNode instanceof HTMLStyleElement) {
				clonedInlineSheets.push(clonedSheet);
			} else if (originalSheet.ownerNode instanceof HTMLLinkElement) {
				clonedExternalSheets.push(clonedSheet);
			}

			assert(
				originalSheet.ownerNode instanceof HTMLStyleElement || originalSheet.ownerNode instanceof HTMLLinkElement,
				'Expected sheet.ownerNode to be a style or link element',
			);
			sheetToOwnerNodeMap.set(clonedSheet, originalSheet.ownerNode!);
		}

		this.shadowRoot!.adoptedStyleSheets = [...clonedExternalSheets, ...this.shadowRoot!.adoptedStyleSheets];

		return function restoreStyles() {
			for (const inlineSheet of clonedInlineSheets) {
				const ownerNode = sheetToOwnerNodeMap.get(inlineSheet)!;
				const newInlineSheet = ownerNode.sheet!;
				for (const rule of inlineSheet.cssRules) {
					newInlineSheet.insertRule(rule.cssText, newInlineSheet.cssRules.length);
				}
				redirectSheetMutations(inlineSheet, newInlineSheet);
			}
			for (const externalSheet of clonedExternalSheets) {
				const ownerNode = sheetToOwnerNodeMap.get(externalSheet)! as HTMLLinkElement;

				// HTMLLinkElement doesn't fire load events when the link/sheet is reloaded
				// so we use the PerformanceObserver to detect when the sheet is done loading
				const observer = new PerformanceObserver((list) => {
					list.getEntries().forEach((entry) => {
						if (entry.name === ownerNode.href) {
							// now tha the sheet is loaded, we can delete the rules we put into the constructed sheet to prevent FOUC
							while (externalSheet.cssRules.length > 0) {
								externalSheet.deleteRule(0);
							}
							observer.disconnect();
						}
					});
				});

				observer.observe({ type: 'resource' });
			}
		};
	}

	#neutralizeScriptTags() {
		const scripts = [...this.shadowRoot!.querySelectorAll('script')];
		scripts.forEach((script) => {
			const type = script.getAttribute('type');
			if (type) script.setAttribute('data-script-type', type);
			script.setAttribute('type', 'inert');
		});
	}

	#restoreScriptTags() {
		const scripts = [...this.shadowRoot!.querySelectorAll('script')];
		scripts.forEach((script) => {
			script.removeAttribute('type');
			const originalType = script.getAttribute('data-script-type');
			if (originalType) script.setAttribute('type', originalType);
			script.removeAttribute('data-script-type');
		});
	}

	// Make a best-effort attempt at capturing selection state.
	// Note that ShadowRoot.getSelection() is only supported in Chromium browsers.
	// Also, Selection.getRangeAt() has unspecified behavior for selections that
	// span across shadow root boundaries. We can utilize
	// https://developer.mozilla.org/en-US/docs/Web/API/Selection/getComposedRanges
	// to help with this once it gets more browser support.
	#getSelectionRange() {
		try {
			return (this.shadowRoot as unknown as Document).getSelection()?.getRangeAt(0);
		} catch {
			return null;
		}
	}

	#setSelectionRange(range: Range) {
		try {
			const selection = (this.shadowRoot as unknown as Document).getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
		} catch {}
	}
}

function redirectSheetMutations(source: CSSStyleSheet, target: CSSStyleSheet) {
	for (const prop of ['insertRule', 'deleteRule', 'replace', 'replaceSync', 'addRule', 'deleteRule']) {
		// @ts-expect-error
		source[prop] = function reframedStyleSheetMutator() {
			// @ts-expect-error
			return target[prop].apply(target, arguments);
		};
	}
	Object.defineProperties(source, {
		cssRules: {
			get() {
				return target.cssRules;
			},
		},
		rules: {
			get() {
				return target.rules;
			},
		},
	});
}

function parseBooleanAttribute(value: string | null): boolean | undefined {
	return value === 'true' ? true : value === 'false' ? false : undefined;
}
