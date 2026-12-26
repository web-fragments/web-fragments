import { getNativeComposedPath, getNativeTarget, isFragmentListener, isolateEventPatches } from './event-patches';
import { callHistoryFromFragment, onHostNavigation } from './host-navigation';
import { initializeMainContextPatchesInFrame, registerFragmentRealm } from './main-patches';
import { adopt, delegateMembers, findNative, patchMembers, subclassHostConstructor } from './realm-patches';
import { ReframedShadowRoot, reframedMetadataSymbol } from './reframed';
import { execToInertScriptMap, nativeDispatchEvent } from './script-execution';
import { assert } from './utils/assert';
import { rewriteQuerySelector } from './utils/selector-helpers';

/**
 * Apply monkey-patches to the source iframe so that we trick code running in it to behave as if it
 * was running in the main frame.
 */
export function initializeIFrameContext(
	iframe: HTMLIFrameElement,
	reframedShadowRoot: ReframedShadowRoot,
	wfDocumentElement: HTMLElement,
	boundNavigation: boolean,
	fragmentAbortController: AbortController,
) {
	assert(
		iframe.contentWindow !== null && iframe.contentDocument !== null,
		'attempted to patch iframe before it was ready',
	);

	const iframeWindow = iframe.contentWindow as Window & typeof globalThis;
	const iframeDocument = iframe.contentDocument;

	// When an iframe element is added to the page, it always triggers a load event
	// even if the src is empty. In this case, don't monkey patch the iframe document
	// because we will end up doing it twice.
	if (iframeWindow?.location.origin === 'null' && iframeWindow?.location.protocol === 'about:') {
		return;
	}

	const mainDocument = reframedShadowRoot.host.ownerDocument;
	const mainWindow = mainDocument.defaultView!;

	initializeMainContextPatchesInFrame(iframeWindow);
	registerFragmentRealm(iframeWindow);
	const isolateListener = isolateEventPatches(iframeWindow);

	/** ---------------------------------------------- Window Patches ------------------------------------------------ */

	/**
	 * START> WINDOW: GLOBAL CONSTRUCTORS PATCHES
	 */
	// Browsers create a constructor only when something reads it, which takes time and memory, so don't read the large
	// groups of constructors that inherit the patch from a parent constructor, such as Element or Event.
	const inheritsPatch = /^(HTML|SVG).*Element$|.Event$|^CSS.+Rule$/;
	// Firefox's KeyEvent and WebKit's GestureEvent don't inherit from a patched constructor.
	const needsOwnPatch = /^(Key|Gesture)Event$/;
	const globalConstructors: Function[] = Object.getOwnPropertyNames(iframeWindow)
		.filter((name) => /^[A-Z]/.test(name) && (!inheritsPatch.test(name) || needsOwnPatch.test(name)))
		.map((name) => Object.getOwnPropertyDescriptor(iframeWindow, name)?.value)
		.filter((value) => typeof value === 'function');

	function hasInstance(this: Function, instance: any) {
		const parentContextConstructor: Function = mainWindow[this.name as keyof typeof mainWindow];

		return (
			Function.prototype[Symbol.hasInstance].call(this, instance) ||
			(typeof parentContextConstructor === 'function' && instance instanceof parentContextConstructor)
		);
	}

	// extend global constructors to support instanceof checks using
	// their equivalent constructor from the parent execution context
	globalConstructors.forEach((constructor) => {
		try {
			Object.defineProperty(constructor, Symbol.hasInstance, {
				value: hasInstance,
				configurable: true,
			});
		} catch (e) {
			console.warn(
				`WebFragments: failed to patch \`${constructor.name}[Symbol.hasInstance]\`\nA browser extension might be interfering with the browser APIs...\nSome application functionality may not work as expected!`,
				'\nError:',
				e,
				`\nDescriptor:`,
				Object.getOwnPropertyDescriptor(constructor, Symbol.hasInstance),
			);
		}
	});
	// END> WINDOW: GLOBAL CONSTRUCTORS PATCHES

	/**
	 * START> WINDOW: MISC PATCHES
	 */
	iframeWindow.IntersectionObserver = subclassHostConstructor(mainWindow.IntersectionObserver);
	iframeWindow.MutationObserver = subclassHostConstructor(mainWindow.MutationObserver);
	iframeWindow.ResizeObserver = subclassHostConstructor(mainWindow.ResizeObserver);

	// CSSStyleSheet don't work across documents, so we need to use the constructor from the main context
	iframeWindow.CSSStyleSheet = subclassHostConstructor(mainWindow.CSSStyleSheet);

	// The browser creates the style sheets of <style> and <link> elements with the host realm's prototype. Tools such as
	// session recorders patch the prototype to see the rules that CSS-in-JS libraries insert.
	const styleSheetPrototype = iframeWindow.CSSStyleSheet.prototype;
	const adoptAllStyleSheets = () => {
		for (const styleSheet of reframedShadowRoot.styleSheets) adopt(styleSheet, styleSheetPrototype);
	};
	styleSheetAdopters.set(iframeDocument, adoptAllStyleSheets);

	const { matchMedia } = mainWindow;
	const { prototype: mediaQueryListPrototype } = iframeWindow.MediaQueryList;
	iframeWindow.matchMedia = {
		matchMedia(...args: Parameters<typeof matchMedia>) {
			// needs to be called on mainWindow, otherwise it operates on the iframe window
			return adopt(Reflect.apply(matchMedia, mainWindow, args), mediaQueryListPrototype);
		},
	}.matchMedia;

	// Firefox doesn't run animation frame callbacks in hidden iframes, so schedule them on the main window,
	// which also aligns them with the frames the fragment's DOM is rendered in
	iframeWindow.requestAnimationFrame = mainWindow.requestAnimationFrame.bind(mainWindow);
	iframeWindow.cancelAnimationFrame = mainWindow.cancelAnimationFrame.bind(mainWindow);

	// Firefox doesn't run view transition update callbacks in hidden iframes, which leaves the update (often a
	// client-side navigation's DOM changes) pending forever. The fragment's DOM isn't rendered by the iframe, so a
	// transition there can't animate anything in any browser. Skip it the way browsers skip transitions in hidden
	// documents: the update callback still runs, `ready` rejects and `finished` settles once the update is done.
	if (typeof iframeDocument.startViewTransition === 'function') {
		patchMembers(iframeDocument, {
			startViewTransition: {
				value: function startViewTransition(
					callbackOptions?: ViewTransitionUpdateCallback | StartViewTransitionOptions,
				): ViewTransition {
					const update = typeof callbackOptions === 'function' ? callbackOptions : callbackOptions?.update;
					const types = typeof callbackOptions === 'object' ? callbackOptions?.types : undefined;
					const updateCallbackDone = Promise.resolve().then(() => update?.());
					const ready = Promise.reject(
						new DOMException(
							'Skipping view transition because the fragment is not rendered by its own document.',
							'InvalidStateError',
						),
					);
					// like in browsers, the skipped transition's rejected ready promise is not an unhandled rejection
					ready.catch(() => {});
					return {
						updateCallbackDone,
						ready,
						finished: updateCallbackDone.then(() => {}),
						types: new Set(types ?? []),
						skipTransition() {},
					} as unknown as ViewTransition;
				},
			},
		});
	}

	// Some APIs, such as the clipboard, only work in the window that the user interacts with
	delegateMembers(iframeWindow.navigator, mainWindow.navigator);

	// dispatch events onto the shadowRoot if the event is not one of the special iframe events
	patchMembers(iframeWindow, {
		dispatchEvent: {
			value(event: Event): boolean {
				if (iframeEvents.includes(event?.type)) {
					return nativeDispatchEvent.call(iframeWindow, event);
				} else {
					return reframedShadowRoot.dispatchEvent(event);
				}
			},
		},
	});

	const windowSizeProperties: (keyof Pick<Window, 'innerHeight' | 'innerWidth' | 'outerHeight' | 'outerWidth'>)[] = [
		'innerHeight',
		'innerWidth',
		'outerHeight',
		'outerWidth',
	];
	for (const windowSizeProperty of windowSizeProperties) {
		// keep the browser's setter, which replaces the property with the assigned value
		Object.defineProperty(iframeWindow, windowSizeProperty, {
			...Object.getOwnPropertyDescriptor(iframeWindow, windowSizeProperty),
			get: function reframedWindowSizeGetter() {
				return mainWindow[windowSizeProperty];
			},
		});
	}

	const { visualViewport } = iframeWindow;
	const mainVisualViewport = mainWindow.visualViewport;
	if (visualViewport && mainVisualViewport) {
		const eventHandlers = /^on/;
		delegateMembers(visualViewport, mainVisualViewport, eventHandlers);
		// the iframe isn't rendered, so its own viewport never changes
		for (const eventName of ['resize', 'scroll', 'scrollend']) {
			mainVisualViewport.addEventListener(
				eventName,
				() => nativeDispatchEvent.call(visualViewport, new Event(eventName)),
				{ signal: fragmentAbortController.signal },
			);
		}
	}
	// END> WINDOW: MISC PATCHES

	/**
	 * START> WINDOW: HISTORY PATCHES
	 */

	// WARNING: Be sure this class stays declared inside of this function!
	// We rely on each reframed context having its own instance of this constructor
	// so we can use an instanceof check to avoid double-handling the event inside
	// the same context it was dispatched from.
	class SyntheticPopStateEvent extends PopStateEvent {}

	if (boundNavigation) {
		setInternalReference(iframeWindow, 'history');

		const isHistoryMethod = (property: PropertyKey) =>
			typeof Object.getOwnPropertyDescriptor(History.prototype, property)?.value === 'function';

		// The history methods that the fragment sees: reframed's wrappers below, or whatever the fragment assigned instead,
		// such as a router's or an analytics script's own wrappers. Just like on a page of its own, the fragment's code then
		// calls what it assigned, but the assignment stays in the fragment: the app shell and other fragments keep their
		// own methods, also after the fragment is removed.
		const fragmentHistoryMethods = new Map<PropertyKey, unknown>();

		const historyProxy: History = new Proxy(mainWindow.history, {
			get(target, property) {
				if (isHistoryMethod(property)) {
					if (!fragmentHistoryMethods.has(property)) {
						fragmentHistoryMethods.set(property, function (this: unknown, ...args: unknown[]) {
							const result = callHistoryFromFragment(() =>
								Reflect.apply(
									History.prototype[property as keyof History],
									this === historyProxy ? target : this,
									args,
								),
							);

							// dispatch a popstate event on the main window to inform listeners of a location change
							mainWindow.dispatchEvent(new SyntheticPopStateEvent('popstate'));
							return result;
						});
					}
					return fragmentHistoryMethods.get(property);
				}

				return Reflect.get(target, property, target);
			},
			set(target, property, value) {
				if (isHistoryMethod(property)) {
					fragmentHistoryMethods.set(property, value);
					return true;
				}
				return Reflect.set(target, property, value);
			},
			defineProperty(target, property, descriptor) {
				if (isHistoryMethod(property)) {
					// only plain, configurable values can be kept in the fragment without breaking the proxy's invariants
					if (!('value' in descriptor) || descriptor.configurable === false) return false;
					fragmentHistoryMethods.set(property, descriptor.value);
					return true;
				}
				return Reflect.defineProperty(target, property, descriptor);
			},
			deleteProperty(target, property) {
				if (isHistoryMethod(property)) {
					// like deleting an own property that shadows the prototype's method: reads return reframed's wrapper again
					fragmentHistoryMethods.delete(property);
					return true;
				}
				return Reflect.deleteProperty(target, property);
			},
		});

		Object.defineProperties(iframeWindow, {
			history: {
				get() {
					return historyProxy;
				},
				configurable: true,
			},
		});
	} else {
		const standaloneHistoryStack: Array<{ state: any; title: string; url: string | null }> = [
			{ state: iframeWindow.history.state, title: iframeDocument.title, url: iframeWindow.location.href },
		];
		let standaloneHistoryCursor = 0;
		const nativeReplaceState = iframeWindow.history.replaceState.bind(iframeWindow.history);

		// for standalone fragments we should always use replaceState instead of pushState so that we don't create unexpected history entries
		// in order for back() and forward() to work correctly, we need to implement our own history stack with the behavior similar to window.history
		Object.defineProperties(iframeWindow.history, {
			pushState: {
				value: function reframedStandalonePushState(state: any, title: string, url?: string | null) {
					if (standaloneHistoryCursor !== standaloneHistoryStack.length - 1) {
						standaloneHistoryStack.splice(standaloneHistoryCursor + 1);
					}
					standaloneHistoryStack.push({ state, title, url: url ?? null });
					standaloneHistoryCursor++;
					nativeReplaceState(state, title, url);
				},
				writable: true,
				configurable: true,
			},

			replaceState: {
				value: function reframedStandaloneReplaceState(state: any, title: string, url?: string | null) {
					nativeReplaceState(state, title, url);
					// keep the current entry in sync so that back() and forward() restore the replaced location
					standaloneHistoryStack[standaloneHistoryCursor] = { state, title, url: iframeWindow.location.href };
				},
				writable: true,
				configurable: true,
			},

			back: {
				value: function reframedStandaloneBack() {
					if (standaloneHistoryCursor === 0) return;

					standaloneHistoryCursor--;

					let { state, title, url } = standaloneHistoryStack[standaloneHistoryCursor];
					nativeReplaceState(state, title, url);
				},
				writable: true,
				configurable: true,
			},

			forward: {
				value: function reframedStandaloneForward() {
					if (standaloneHistoryCursor === standaloneHistoryStack.length - 1) return;

					standaloneHistoryCursor++;

					let { state, title, url } = standaloneHistoryStack[standaloneHistoryCursor];
					nativeReplaceState(state, title, url);
				},
				writable: true,
				configurable: true,
			},

			length: {
				get() {
					return standaloneHistoryStack.length;
				},
				configurable: true,
			},
		});
	}

	if (boundNavigation) {
		// When a navigation event occurs on the main window, either programmatically through the History API or by the back/forward button,
		// we need to reflect those changes onto the iframe's location via history.replaceState().
		// Finally, dispatch a PopStateEvent so that fragments that are listening to popstate event are
		// made aware of a location change and retrigger their render updates.
		const handleNavigate = (e: Event) => {
			getInternalReference(iframeWindow, 'history').replaceState(window.history.state, '', window.location.href);

			if (e instanceof SyntheticPopStateEvent) {
				return;
			}

			nativeDispatchEvent.call(iframeWindow, new PopStateEvent('popstate', e instanceof PopStateEvent ? e : undefined));
		};

		onHostNavigation(handleNavigate, fragmentAbortController.signal);
	}
	// END> WINDOW: HISTORY PATCHES

	/** ---------------------------------------------- Document Patches ------------------------------------------------ */

	/**
	 * START> DOCUMENT PATCHES
	 */
	setInternalReference(iframeDocument, 'body');

	const getUnpatchedIframeDocumentCurrentScript = Object.getOwnPropertyDescriptor(
		Object.getPrototypeOf(Object.getPrototypeOf(iframeDocument)),
		'currentScript',
	)!.get!.bind(iframeDocument);

	patchMembers(iframeDocument, {
		title: {
			get: function () {
				return (
					// https://html.spec.whatwg.org/multipage/dom.html#document.title
					wfDocumentElement.querySelector('title')?.textContent?.trim() ?? '[reframed document]'
				);
			},
			set: function (newTitle: string) {
				const titleElement = wfDocumentElement.querySelector('title');
				if (titleElement) {
					titleElement.textContent = newTitle;
				}
				if (boundNavigation) {
					mainDocument.title = newTitle;
				}
			},
		},

		readyState: {
			get() {
				return reframedShadowRoot[reframedMetadataSymbol].iframeDocumentReadyState;
			},
		},

		currentScript: {
			get() {
				// grab the currently executing script in the iframe, and map it to its clone in the main document
				return execToInertScriptMap.get(getUnpatchedIframeDocumentCurrentScript());
			},
		},

		// redirect getElementById to be a scoped reframedContainer.querySelector query
		getElementById: {
			value(id: string) {
				return wfDocumentElement.querySelector(`[id="${id}"]`);
			},
		},

		getElementsByClassName: {
			value(names: string) {
				return wfDocumentElement.getElementsByClassName(names);
			},
		},

		getElementsByName: {
			value(name: string) {
				return wfDocumentElement.querySelector(`[name="${name}"]`);
			},
		},

		getElementsByTagNameNS: {
			value(namespaceURI: string | null, name: string) {
				return wfDocumentElement.getElementsByTagNameNS(namespaceURI, name);
			},
		},

		// redirect to mainDocument
		activeElement: {
			get: () => {
				return (
					reframedShadowRoot.activeElement ??
					(mainDocument.activeElement === mainDocument.body ? iframeDocument.body : null)
				);
			},
		},

		styleSheets: {
			get: () => {
				adoptAllStyleSheets();
				return reframedShadowRoot.styleSheets;
			},
		},

		adoptedStyleSheets: {
			get() {
				return reframedShadowRoot.adoptedStyleSheets;
			},
			set(value: CSSStyleSheet[]) {
				reframedShadowRoot.adoptedStyleSheets = value;
			},
		},

		dispatchEvent: {
			value(event: Event) {
				return wfDocumentElement.dispatchEvent(event);
			},
		},

		childElementCount: {
			get() {
				return wfDocumentElement.childElementCount;
			},
		},

		hasChildNodes: {
			value(id: string) {
				return wfDocumentElement.hasChildNodes();
			},
		},

		children: {
			get() {
				return wfDocumentElement.children;
			},
		},

		firstElementChild: {
			get() {
				return wfDocumentElement.firstElementChild;
			},
		},

		firstChild: {
			get() {
				return wfDocumentElement.firstChild;
			},
		},

		lastElementChild: {
			get() {
				return wfDocumentElement.lastElementChild;
			},
		},

		lastChild: {
			get() {
				return wfDocumentElement.lastChild;
			},
		},

		/**
		 * The following properties are references to special elements in a Document (html, head, body).
		 * The browser does not allow multiple instances of these elements within a Document,
		 * so we cannot render true <html>, <head>, <body> elements within the shadow root of a fragment.
		 *
		 * Instead, render custom elements (wf-html, wf-head, wf-body) that act like the html, head, and body.
		 * The tagName and nodeName properties of these custom elements are then
		 * patched to return "HTML", "HEAD", and "BODY", respectively.
		 *
		 * iframeDocument query methods must also be patched for custom wf-html, wf-head, and wf-body elements.
		 * CSS Selector queries that contain html,head,body tag selectors are rewritten to the custom elements
		 */
		querySelector: {
			value(selector: string) {
				return wfDocumentElement.querySelector(rewriteQuerySelector(selector));
			},
		},
		querySelectorAll: {
			value(selector: string) {
				return wfDocumentElement.querySelectorAll(rewriteQuerySelector(selector));
			},
		},
		getElementsByTagName: {
			value(tagName: string) {
				// The shadowRoot node itself does not have a getElementsByTagName method.
				// For html, head, and body, rely on the patched querySelectorAll method on iframeDocument.
				// This will return a NodeList instead of an HTMLCollection, which will suffice for most use cases.
				return wfDocumentElement.querySelectorAll(rewriteQuerySelector(tagName));
			},
		},
		documentElement: {
			get() {
				return wfDocumentElement.querySelector('wf-html') ?? wfDocumentElement.firstElementChild;
			},
		},
		head: {
			get() {
				return wfDocumentElement.querySelector('wf-head') ?? wfDocumentElement.firstElementChild;
			},
		},
		body: {
			get() {
				return wfDocumentElement.querySelector('wf-body') ?? wfDocumentElement.firstElementChild;
			},
		},
	} satisfies Partial<Record<keyof Document, any>>);

	// document.createElement & friends patches
	const domCreateProperties: (keyof Pick<
		Document,
		| 'createAttributeNS'
		| 'createCDATASection'
		| 'createComment'
		| 'createDocumentFragment'
		| 'createEvent'
		| 'createExpression'
		| 'createNSResolver'
		| 'createProcessingInstruction'
		| 'createTextNode'
	>)[] = [
		'createAttributeNS',
		'createCDATASection',
		'createComment',
		'createDocumentFragment',
		'createEvent',
		'createExpression',
		'createNSResolver',
		'createProcessingInstruction',
		'createTextNode',
	];
	for (const createProperty of domCreateProperties) {
		patchMembers(iframeDocument, {
			[createProperty]: {
				value: function reframedCreateFn() {
					// @ts-expect-error WTD?!?
					return mainDocument[createProperty].apply(mainDocument, arguments);
				},
			},
		});
	}

	/**
	 * A TreeWalker or NodeIterator rooted at the fragment's `document` must traverse the fragment's DOM, not the hidden
	 * iframe's document. Frameworks such as Qwik 2 walk `document` to find their DOM on startup.
	 *
	 * Root these traversals at wf-document, which stands in for the Document node in the fragment's DOM, so that its
	 * first child is `document.documentElement` (wf-html), just like for a real document.
	 */
	const {
		Range: { prototype: rangePrototype },
		TreeWalker: { prototype: treeWalkerPrototype },
		NodeIterator: { prototype: nodeIteratorPrototype },
	} = iframeWindow;
	patchMembers(iframeDocument, {
		createRange: {
			value: () => adopt(mainDocument.createRange(), rangePrototype),
		},
		createTreeWalker: {
			value: function createTreeWalker(...[root, ...rest]: Parameters<Document['createTreeWalker']>) {
				// A TreeWalker never returns its root, so wf-document stays invisible like the Document node would.
				const walker = mainDocument.createTreeWalker(root === iframeDocument ? wfDocumentElement : root, ...rest);
				return adopt(walker, treeWalkerPrototype);
			},
		},
		createNodeIterator: {
			value: function createNodeIterator(...[root, whatToShow, filter]: Parameters<Document['createNodeIterator']>) {
				if (root !== iframeDocument) {
					return adopt(mainDocument.createNodeIterator(root, whatToShow, filter), nodeIteratorPrototype);
				}

				// A NodeIterator returns its root first if it's accepted. A document root is never an element, so skip
				// wf-document to keep it out of the results.
				const iterator = mainDocument.createNodeIterator(wfDocumentElement, whatToShow, (node: Node) => {
					if (node === wfDocumentElement) return NodeFilter.FILTER_SKIP;
					if (!filter) return NodeFilter.FILTER_ACCEPT;
					return typeof filter === 'function' ? filter(node) : filter.acceptNode(node);
				});
				return adopt(iterator, nodeIteratorPrototype);
			},
		},
	});

	// The browser creates the style sheet of an element when the element is connected, or loaded, and with the host realm's
	// prototype. So elements that the fragment creates return it with the fragment's.
	const adoptStyleSheetOf = (element: Element) => {
		if (!('sheet' in element)) return element;
		const getSheet = findNative(element, 'sheet')!.descriptor.get!;
		return Object.defineProperty(element, 'sheet', {
			configurable: true,
			enumerable: true,
			get() {
				const sheet = getSheet.call(element);
				return sheet && adopt(sheet, styleSheetPrototype);
			},
		});
	};

	patchMembers(iframeDocument, {
		createElement: {
			value: function createElement(...[tagName]: Parameters<Document['createElement']>) {
				const element = Document.prototype.createElement.apply(
					// create the element within iframeDocument if it contains a dash as it could be a custom element defined only in the iframe context
					tagName.includes('-') ? iframeDocument : mainDocument,
					arguments as any,
				);
				return adoptStyleSheetOf(element);
			},
		},
		createElementNS: {
			value: function createElementNS(...[namespaceURI, tagName]: Parameters<Document['createElementNS']>) {
				const element = Document.prototype.createElementNS.apply(
					// create the element within iframeDocument if it contains a dash as it could be a custom element defined only in the iframe context
					namespaceURI === 'http://www.w3.org/1999/xhtml' && tagName.includes('-') ? iframeDocument : mainDocument,
					arguments as any,
				);
				return adoptStyleSheetOf(element);
			},
		},
	});
	// END> DOCUMENT PATCHES

	/** ---------------------------------------------- Event System Patches ------------------------------------------------ */
	/**	 						spec: packages/web-fragments/test/playground/reframed-event-registration/spec.md 												 */

	/**
	 * START> EVENT SYSTEM PATCHES
	 */

	// The browser's own methods. The patched ones are on the fragment realm's EventTarget.prototype, like the native ones, so
	// that the fragment's patches go on top. They get the fragment's own window, document and listeners, and never see the
	// app shell's window or document, on which reframed registers listeners too.
	//
	// The fragment's zone.js (Angular uses it for change detection) is such a patch, and a zone can't span two realms. With
	// Angular, a listener that runs outside of the fragment's zone updates component state, but change detection never runs
	// and the view stays stale (issue #272).
	const { addEventListener, removeEventListener } = iframeWindow.EventTarget.prototype;

	// A list of events for which we don't want to retarget listeners as these events are dispatched in the iframe.
	const iframeEvents = ['load', 'popstate', 'beforeunload', 'unload'];

	/** An event target of the fragment that stands for one in the main context, and the listeners registered for it. */
	type RetargetedTarget = {
		/** the target within the reframed DOM tree */
		reframedTarget: EventTarget;
		mainTarget: EventTarget;
		/**
		 * Maps app provided listeners to listeners actually registered with the DOM. The main purpose of this map is to
		 * facilitate deregistration of event listeners.
		 */
		listeners: WeakMap<
			EventListenerOrEventListenerObject,
			{ reframedListener: EventListenerObject; mainProxyListener: EventListenerObject }
		>;
	};
	const retargetedTargets = new WeakMap<EventTarget, RetargetedTarget>();

	const getWfHtml = () => wfDocumentElement.querySelector('wf-html');
	const getWfBody = () => wfDocumentElement.querySelector('wf-body');

	/**
	 * Returns undefined for every target except the fragment's window, document, <html> and <body>.
	 */
	const getRetargetedTarget = (target: EventTarget, listener: unknown): RetargetedTarget | undefined => {
		const isWindowOrDocument = target === iframeWindow || target === iframeDocument;
		// The app shell's code can listen on the fragment's elements too, and gets the same events as on any other element.
		if (!isWindowOrDocument && !isFragmentListener(listener, iframeWindow)) return undefined;

		const retargetedTarget = retargetedTargets.get(target);
		if (retargetedTarget) return retargetedTarget;

		const targets = (): [reframedTarget: EventTarget, mainTarget: EventTarget] | undefined => {
			if (target === iframeWindow) return [reframedShadowRoot, mainWindow];
			if (target === iframeDocument) return [wfDocumentElement, mainDocument];
			// this runs for every listener on any element, so look at the name before looking for the element
			const { localName } = target as Element;
			if (localName === 'wf-html' && target === getWfHtml()) return [target, mainDocument.documentElement];
			if (localName === 'wf-body' && target === getWfBody()) return [target, mainDocument.body];
			return undefined;
		};
		const [reframedTarget, mainTarget] = targets() ?? [];
		if (!reframedTarget || !mainTarget) return undefined;
		const newRetargetedTarget = { reframedTarget, mainTarget, listeners: new WeakMap() };
		retargetedTargets.set(target, newRetargetedTarget);
		return newRetargetedTarget;
	};

	const mainTargetToReframedTarget = (target: EventTarget): EventTarget => {
		switch (target) {
			case mainWindow:
				return iframeWindow;
			case mainDocument:
				return iframeDocument;
			case mainDocument.documentElement:
				return getWfHtml() ?? target;
			case mainDocument.body:
				return getWfBody() ?? target;
			default:
				console.warn('reframed events: Unknown main context target: ', target);
				return target;
		}
	};

	/**
	 * Calls a listener with an event that looks like the event that the app receives in a standalone mode.
	 */
	const callWithRetargetedEvent = (
		listener: EventListenerOrEventListenerObject,
		event: Event,
		{
			currentTarget,
			target,
			composedPath,
		}: { currentTarget: EventTarget; target: EventTarget; composedPath: EventTarget[] },
	) => {
		const originalEventPrototype = Object.getPrototypeOf(event);
		const eventPatch = Object.create(originalEventPrototype, {
			currentTarget: { get: () => currentTarget },
			target: { get: () => target },
			// like the native method, the app can replace it
			composedPath: { value: () => composedPath, configurable: true, writable: true },
		});

		if (event instanceof UIEvent) {
			Object.defineProperty(eventPatch, 'view', { get: () => iframeWindow });
		}

		// splice the patched event object into the prototype chain, this ensures that:
		// - the instanceof checks keep on working
		// - the isTrusted property is preserved
		// - the properties need to patch get overshadowed in the prototypical lookup with our patched version
		// - unpatching the event is as simple as re-splicing the prototype chain later and removing this object
		Object.setPrototypeOf(event, eventPatch);

		try {
			if (typeof listener === 'function') listener.call(currentTarget, event);
			else listener.handleEvent(event);
		} finally {
			// unpatch the event
			Object.setPrototypeOf(event, originalEventPrototype);
		}
	};

	const createListeners = (currentTarget: EventTarget, listener: EventListenerOrEventListenerObject) => {
		// the listener for the events within the reframed DOM
		const reframedListener = (event: Event) => {
			const target = getNativeTarget(event);
			// TODO(perf): could we defer the composedPath() call until we actually need it
			const originalComposedPath = getNativeComposedPath(event);

			// rewrite the composedPath by removing any references to the main or reframed objects
			let composedPath = [...originalComposedPath];
			if (composedPath.length === 1 && composedPath[0] === reframedShadowRoot) {
				composedPath = [iframeWindow];
			} else {
				composedPath.splice(
					// remove wfDocumentElement and everything above it
					originalComposedPath.indexOf(wfDocumentElement),
					Infinity,
					// and add the iframeDocument and iframeWindow to the list
					iframeDocument,
					iframeWindow,
				);
			}

			callWithRetargetedEvent(listener, event, {
				currentTarget,
				target: target === reframedShadowRoot ? iframeWindow : target,
				composedPath,
			});
		};

		// the proxy listener retargeting the events from the main context
		const mainProxyListener = (event: Event) => {
			const target = getNativeTarget(event);
			if (
				target !== mainWindow &&
				target !== mainDocument &&
				target !== mainDocument.documentElement &&
				target !== mainDocument.body
			) {
				// if the event doesn't target any of the main top level EvenTargets then we can ignore it
				// it is either not relevant for us or it targets an element in the reframed DOM and we'll handle it once it trickles down there
				// TODO: Do we want to allow list a few events such as click, pointerdown, mousedown, etc. and pass those along if they target an element outside of the fragment?
				// 			 This would allow us to handle modal dialog dismissals, without full page overlays.
				return;
			}

			callWithRetargetedEvent(listener, event, {
				currentTarget,
				target: mainTargetToReframedTarget(target),
				// rewrite the composedPath by removing any references to the main or reframed objects
				composedPath: getNativeComposedPath(event).map(mainTargetToReframedTarget),
			});
		};

		return {
			reframedListener: isolateListener(reframedListener),
			mainProxyListener: isolateListener(mainProxyListener),
		};
	};

	const isListener = (listener: unknown): listener is EventListenerOrEventListenerObject =>
		typeof listener === 'function' || (typeof listener === 'object' && listener !== null);

	// assigned, so that they stay writable, configurable and enumerable like the native methods
	iframeWindow.EventTarget.prototype.addEventListener = {
		addEventListener(this: EventTarget | undefined, ...args: Parameters<EventTarget['addEventListener']>) {
			const [eventName, listener, optionsOrCapture] = args;
			// it can be called unbound, in which case the target is the iframe window
			const target = this ?? iframeWindow;

			// the browser ignores a missing listener, and throws for anything else that isn't one
			if (!isListener(listener)) return addEventListener.apply(target, args);

			// if the event is an iframe event, then register the listener directly on the iframe window
			const isIframeEvent = target === iframeWindow && iframeEvents.includes(eventName);
			const retargetedTarget = isIframeEvent ? undefined : getRetargetedTarget(target, listener);

			if (!retargetedTarget) {
				// the app shell's listeners must not see the fragment's patches to an event
				if (isIframeEvent || isFragmentListener(listener, iframeWindow)) args[1] = isolateListener(listener);
				return addEventListener.apply(target, args);
			}

			// normalize the options object
			let options: AddEventListenerOptions =
				typeof optionsOrCapture === 'boolean' ? { capture: optionsOrCapture } : (optionsOrCapture ?? {});

			// browsers default to passive events for the following events
			// https://dom.spec.whatwg.org/#default-passive-value
			if (
				!('passive' in options) &&
				(eventName === 'mousewheel' || eventName === 'touchstart' || eventName === 'touchmove' || eventName === 'wheel')
			) {
				options = { ...options, passive: true };
			}

			const { reframedTarget, mainTarget, listeners } = retargetedTarget;
			let registered = listeners.get(listener);
			if (!registered) {
				registered = createListeners(target, listener);
				listeners.set(listener, registered);
			}

			addEventListener.call(reframedTarget, eventName, registered.reframedListener, options);

			if (eventName === 'DOMContentLoaded' || eventName === 'readystatechange') {
				// DOMContentLoaded and readystatechange events is special in that it doesn't require shadow listeners
				// we dispatch them ourselves on the iframe document
				return;
			}

			// and now let's register the shadow listener onto the main window, document, <html>, or <body>

			// Remove this listener when the fragment is destroyed, or when the app aborts the signal it passed in.
			// The fragment is destroyed when fragmentAbortController is aborted, which happens:
			// - when the <web-fragment-host> is removed from the DOM (except while portaling), before its iframe is removed;
			// - when the fragment iframe reloads or hard-navigates. This is detected only when the new document loads,
			//   so until then the old document's listeners can still fire here even though its JS context is gone.
			// We don't listen for the iframe's "unload" event for this, because Chromium can block it.
			// Code that calls reframed() without <web-fragment-host> must call the abort() that reframed() returns.
			//
			// We don't use AbortSignal.any() to combine the two signals: WebKit garbage-collects the combined signal
			// while the listener is still registered, after which aborting either signal no longer removes the listener.
			let mainProxyListenerAbortSignal = fragmentAbortController.signal;
			const appSignal = options.signal;
			if (appSignal) {
				// Abort a per-listener controller from either signal. Its abort listeners are registered on the source
				// signals, which keeps it alive for as long as the main proxy listener needs it.
				const listenerAbortController = new AbortController();
				const abortListener = () => listenerAbortController.abort();
				const abortListenerOptions = { once: true, signal: listenerAbortController.signal };
				fragmentAbortController.signal.addEventListener('abort', abortListener, abortListenerOptions);
				addEventListener.call(appSignal, 'abort', abortListener, abortListenerOptions);
				if (fragmentAbortController.signal.aborted || appSignal.aborted) {
					listenerAbortController.abort();
				}
				mainProxyListenerAbortSignal = listenerAbortController.signal;
			}
			addEventListener.call(mainTarget, eventName, registered.mainProxyListener, {
				...options,
				signal: mainProxyListenerAbortSignal,
			});
		},
	}.addEventListener;

	iframeWindow.EventTarget.prototype.removeEventListener = {
		removeEventListener(this: EventTarget | undefined, ...args: Parameters<EventTarget['removeEventListener']>) {
			const [eventName, listener, optionsOrCapture] = args;
			// it can be called unbound, in which case the target is the iframe window
			const target = this ?? iframeWindow;

			if (!isListener(listener)) return removeEventListener.apply(target, args);

			const isIframeEvent = target === iframeWindow && iframeEvents.includes(eventName);
			const retargetedTarget = isIframeEvent ? undefined : getRetargetedTarget(target, listener);

			if (!retargetedTarget) {
				if (isIframeEvent || isFragmentListener(listener, iframeWindow)) args[1] = isolateListener(listener);
				return removeEventListener.apply(target, args);
			}

			const { reframedTarget, mainTarget, listeners } = retargetedTarget;
			const registered = listeners.get(listener);
			// we never added this listener
			if (!registered) return;
			removeEventListener.call(reframedTarget, eventName, registered.reframedListener, optionsOrCapture);
			// remove the main proxy listener from the main target it was registered on
			removeEventListener.call(mainTarget, eventName, registered.mainProxyListener, optionsOrCapture);
		},
	}.removeEventListener;

	// END: EVENT SYSTEM PATCHES
}

const styleSheetAdopters = new WeakMap<Document, () => void>();

/**
 * Makes the style sheets that are in the fragment's DOM inherit from the fragment's CSSStyleSheet.prototype.
 */
export function adoptStyleSheets(iframeDocument: Document) {
	styleSheetAdopters.get(iframeDocument)?.();
}

const reframedReferencesSymbol = Symbol('reframed:references');

function setInternalReference<T extends object>(target: T, key: keyof T) {
	(target as any)[reframedReferencesSymbol] ??= {};
	(target as any)[reframedReferencesSymbol][key] = Reflect.get(target, key);
}

export function getInternalReference<T extends object, K extends keyof T>(target: T, key: K): T[K] {
	const references = (target as any)[reframedReferencesSymbol];
	if (!references || references[key] === undefined) {
		throw new Error(`Attempted to access internal reference "${String(key)}" before it was set.`);
	}

	return references[key];
}
