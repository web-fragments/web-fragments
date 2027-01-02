import { getNativeComposedPath, getNativeTarget, isFromFragment, isolateEventPatches } from './event-patches';
import { callHistoryFromFragment, onHostNavigation } from './host-navigation';
import {
	initializeMainContextPatchesInFrame,
	patchDocumentFragmentInFrame,
	patchRangeInFrame,
	registerFragmentRealm,
} from './main-patches';
import type { FragmentDocument } from './fragment-document';
import { trackMediaQueryLists } from './match-media';
import { adopt, delegateMembers, findNative, imitate, patchMembers, subclassHostConstructor } from './realm-patches';
import type { ReframedShadowRoot } from './reframed';
import { nativeDispatchEvent } from './scripts';
import { createStyleSheetList } from './style-sheets';
import { assert } from './utils/assert';
import { createCleanup } from './utils/cleanup';
import { rewriteQuerySelector } from './utils/selector-helpers';

/**
 * Apply monkey-patches to the reframed iframe so that we trick code running in it to behave as if it
 * was running in the main frame.
 */
export function initializeIFrameContext(
	iframe: HTMLIFrameElement,
	reframedShadowRoot: ReframedShadowRoot,
	wfDocumentElement: HTMLElement,
	boundNavigation: boolean,
	fragmentAbortController: AbortController,
	fragmentDocument: FragmentDocument,
	fragmentId: string,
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
	patchRangeInFrame(iframeWindow);
	patchDocumentFragmentInFrame(iframeWindow);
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
	// The nodes of the fragment's document are in the shadow root. Scripts that block other scripts, such as those of cookie
	// consent tools, observe the document for them.
	const DocumentMutationObserver = class MutationObserver extends mainWindow.MutationObserver {
		observe(target: Node, options?: MutationObserverInit) {
			super.observe(target === iframeDocument ? reframedShadowRoot : target, options);
		}
	};
	const disconnectWhenDestroyed = createCleanup<IntersectionObserver>(fragmentAbortController.signal, (observer) =>
		observer.disconnect(),
	);
	const DocumentIntersectionObserver = class IntersectionObserver extends mainWindow.IntersectionObserver {
		constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
			const observesDocument = options?.root === iframeDocument;
			super(callback, observesDocument ? { ...options, root: mainWindow.document } : options);
			// the main document keeps its observers, and with them the fragment's callback, for as long as the page
			if (observesDocument) disconnectWhenDestroyed(this);
		}
		get root() {
			const root = super.root;
			return root === mainWindow.document ? iframeDocument : root;
		}
	};
	copyMembers(mainWindow.MutationObserver, DocumentMutationObserver);
	copyMembers(mainWindow.IntersectionObserver, DocumentIntersectionObserver);
	iframeWindow.MutationObserver = subclassHostConstructor(DocumentMutationObserver);
	iframeWindow.IntersectionObserver = subclassHostConstructor(DocumentIntersectionObserver);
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

	const mediaQueryLists = trackMediaQueryLists(fragmentAbortController.signal);
	const { prototype: mediaQueryListPrototype } = iframeWindow.MediaQueryList;
	iframeWindow.matchMedia = imitate(
		(query: string) => mediaQueryLists.track(adopt(mainWindow.matchMedia(query), mediaQueryListPrototype)),
		iframeWindow.matchMedia,
	);

	// Firefox doesn't render a hidden iframe, and computes no styles through its window: every computed style is empty
	// there. The fragment's elements are in the app shell's document, whose window computes their styles in every browser.
	iframeWindow.getComputedStyle = mainWindow.getComputedStyle.bind(mainWindow);

	// Firefox doesn't run animation frame callbacks in hidden iframes, so schedule them on the main window,
	// which also aligns them with the frames the fragment's DOM is rendered in
	// The timestamp must be comparable to the fragment's `performance.now()`, which counts from when the iframe was created.
	const timeOriginOffset = iframeWindow.performance.timeOrigin - mainWindow.performance.timeOrigin;
	iframeWindow.requestAnimationFrame = (callback) =>
		mainWindow.requestAnimationFrame((timestamp) => {
			// The frames of the main window go on after the fragment is destroyed.
			if (fragmentAbortController.signal.aborted) return;
			try {
				// the frame can have started before the iframe was created
				callback(Math.max(0, timestamp - timeOriginOffset));
			} catch (error) {
				// otherwise it would be reported to the host's window
				iframeWindow.reportError(error);
			}
		});
	iframeWindow.cancelAnimationFrame = mainWindow.cancelAnimationFrame.bind(mainWindow);

	// Firefox doesn't advance the timeline of the document of an iframe that it doesn't render, so an animation that the
	// fragment constructs never starts there. In that case, answer `document.timeline` with a timeline of the app shell's
	// document that counts from when the iframe was created, like the iframe's own timeline and like the timestamps of
	// the animation frames above. Where the browser advances the iframe's timeline, the fragment keeps it.
	if (!isRendered(iframeWindow)) {
		let timeline: DocumentTimeline | undefined;
		const getTimeline = () => (timeline ??= new mainWindow.DocumentTimeline({ originTime: timeOriginOffset }));
		patchMembers(iframeDocument, { timeline: { get: getTimeline } });

		// `new Animation(effect)` uses the timeline of the iframe's document. A proxy leaves `Animation.prototype`, and with
		// it the prototype of the animations and of the subclasses of Animation, as they are.
		const NativeAnimation = iframeWindow.Animation;
		iframeWindow.Animation = new Proxy(NativeAnimation, {
			construct(target, args, newTarget) {
				// like in the browser, `undefined` is no timeline given, and `null` is an animation without a timeline
				if (args[1] === undefined) args[1] = getTimeline();
				return Reflect.construct(target, args, newTarget);
			},
		});
		NativeAnimation.prototype.constructor = iframeWindow.Animation;
		// the browser's own subclasses inherit from the constructor behind the proxy
		Object.setPrototypeOf(iframeWindow.CSSAnimation, iframeWindow.Animation);
		Object.setPrototypeOf(iframeWindow.CSSTransition, iframeWindow.Animation);

		// A timeline that the fragment constructs stands still too. So `new DocumentTimeline()` makes a timeline of the app
		// shell's document, with the prototype of the fragment's realm, whose origin time counts from when the iframe was
		// created.
		const NativeDocumentTimeline = iframeWindow.DocumentTimeline;
		iframeWindow.DocumentTimeline = new Proxy(NativeDocumentTimeline, {
			construct(_target, [options]: [DocumentTimelineOptions?], newTarget) {
				const originTime = timeOriginOffset + Number(options?.originTime ?? 0);
				return Reflect.construct(mainWindow.DocumentTimeline, [{ originTime }], newTarget);
			},
		});
		NativeDocumentTimeline.prototype.constructor = iframeWindow.DocumentTimeline;
	}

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

	// The browser leaves `window.event` undefined while it dispatches an event in a shadow tree.
	const getNativeEvent = Object.getOwnPropertyDescriptor(iframeWindow, 'event')?.get;
	if (getNativeEvent) {
		Object.defineProperty(iframeWindow, 'event', {
			get: () => getNativeEvent.call(iframeWindow) ?? fragmentDocument.currentEvent,
			set(value) {
				Object.defineProperty(iframeWindow, 'event', { value, configurable: true, enumerable: true, writable: true });
			},
			configurable: true,
			enumerable: true,
		});
	}

	// Some APIs, such as the clipboard, only work in the window that the user interacts with
	delegateMembers(iframeWindow.navigator, mainWindow.navigator);

	// dispatch events onto the shadowRoot if the event is not one of the special iframe events
	patchMembers(iframeWindow, {
		dispatchEvent: {
			value(event: Event): boolean {
				return iframeWindowEvents.has(event?.type)
					? nativeDispatchEvent.call(iframeWindow, event)
					: reframedShadowRoot.dispatchEvent(event);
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
	 * START> WINDOW: NETWORK REQUEST PATCHES
	 *
	 * Tag the fragment's own fetch() and XMLHttpRequest calls with the X-Web-Fragment-Id header, so that the gateway
	 * knows which fragment made them, just like it does for the soft navigation requests reframed makes.
	 *
	 * Only same-origin requests are tagged: on a cross-origin request a custom header would trigger a CORS preflight,
	 * which third-party APIs often don't allow. On a same-origin request, reframed replaces any X-Web-Fragment-Id value
	 * that the fragment set itself, so the tag always names the fragment that made the request.
	 *
	 * The tag is a routing hint, not a security boundary: anyone can send this header, so neither the gateway nor
	 * fragment endpoints may trust it to authenticate a request.
	 */
	const fragmentIdHeader = 'X-Web-Fragment-Id';
	const isSameOrigin = (url: string | URL) => {
		try {
			return new URL(url, iframeWindow.location.href).origin === mainWindow.origin;
		} catch {
			// an invalid url: let the original API report the error
			return false;
		}
	};

	// the fragment can patch these, and must not see what reframed does with them
	const { fetch: originalFetch, Request: OriginalRequest } = iframeWindow;
	const { clone: cloneRequest } = OriginalRequest.prototype;
	const { set: setHeader } = iframeWindow.Headers.prototype;
	iframeWindow.fetch = function reframedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
		let request: Request;
		try {
			request = new OriginalRequest(input, init);
		} catch {
			// invalid input: let the original fetch() reject with its own error
			return originalFetch.call(iframeWindow, input, init);
		}
		// Firefox drops keepalive when it copies a Request, as fetch() and clone() do, so it's passed on explicitly.
		// fetch() resets the referrer and its policy when it gets any options, so they're passed on too.
		const { keepalive, referrer, referrerPolicy } = request;
		const options = { keepalive, referrer, referrerPolicy };
		if (!isSameOrigin(request.url)) {
			return originalFetch.call(iframeWindow, request, options);
		}

		// If the server redirects a same-origin request to another origin, such as a file host, the header makes the
		// browser send a CORS preflight request there, which many such hosts reject. The browser can't drop the header
		// after the redirect, so a GET or HEAD request that fails is sent again once without it, as it would be sent
		// without reframed. A retry is safe for these methods, and costs one extra request only when a request fails.
		const untaggedRequest = request.method === 'GET' || request.method === 'HEAD' ? cloneRequest.call(request) : null;

		// a no-cors request silently drops custom headers, which is fine
		setHeader.call(request.headers, fragmentIdHeader, fragmentId);
		const response = originalFetch.call(iframeWindow, request, options);
		if (!untaggedRequest) {
			return response;
		}
		return response.catch((error: unknown) => {
			// fetch() reports network and CORS errors as a TypeError, from the fragment's realm; an abort isn't retried
			if ((error as Error)?.name !== 'TypeError' || untaggedRequest.signal.aborted) {
				throw error;
			}
			return originalFetch.call(iframeWindow, untaggedRequest, options);
		});
	};

	const xhrPrototype = iframeWindow.XMLHttpRequest.prototype;
	const { open: originalXhrOpen, setRequestHeader: originalXhrSetRequestHeader, send: originalXhrSend } = xhrPrototype;
	const xhrRequestsToTag = new WeakSet<XMLHttpRequest>();

	xhrPrototype.open = function reframedXhrOpen(this: XMLHttpRequest, _method: string, url: string | URL) {
		if (isSameOrigin(url)) {
			xhrRequestsToTag.add(this);
		} else {
			xhrRequestsToTag.delete(this);
		}
		// keep the arguments as they came, since open() tells its sync and async overloads apart by their count
		return originalXhrOpen.apply(this, arguments as unknown as Parameters<XMLHttpRequest['open']>);
	} as XMLHttpRequest['open'];

	xhrPrototype.setRequestHeader = function reframedXhrSetRequestHeader(
		this: XMLHttpRequest,
		name: string,
		value: string,
	) {
		if (xhrRequestsToTag.has(this) && name.toLowerCase() === fragmentIdHeader.toLowerCase()) {
			// setRequestHeader() appends to a header's value, so skip the fragment's own value and set ours in send()
			return;
		}
		return originalXhrSetRequestHeader.call(this, name, value);
	};

	xhrPrototype.send = function reframedXhrSend(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
		if (xhrRequestsToTag.has(this)) {
			xhrRequestsToTag.delete(this);
			originalXhrSetRequestHeader.call(this, fragmentIdHeader, fragmentId);
		}
		return originalXhrSend.call(this, body);
	};
	// END> WINDOW: NETWORK REQUEST PATCHES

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

	const nativeOpen = iframeWindow.open;
	const getHtmlElementsByTagName = (name: string) =>
		wfDocumentElement.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', name);

	const styleSheets = createStyleSheetList(reframedShadowRoot);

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

		currentScript: {
			get() {
				return fragmentDocument.currentScript;
			},
		},

		write: {
			value(...strings: unknown[]) {
				fragmentDocument.write(strings);
			},
		},

		writeln: {
			value(...strings: unknown[]) {
				fragmentDocument.write(strings, '\n');
			},
		},

		open: {
			value(url?: string, name?: string, features?: string) {
				if (arguments.length > 2) return nativeOpen.call(iframeWindow, url, name, features);
				fragmentDocument.openReplacement();
				return iframeDocument;
			},
		},

		close: {
			value() {
				void fragmentDocument.closeReplacement();
			},
		},

		getElementById: {
			value(id: string) {
				return reframedShadowRoot.getElementById(id);
			},
		},

		getElementsByClassName: {
			value(names: string) {
				return wfDocumentElement.getElementsByClassName(names);
			},
		},

		getElementsByName: {
			value(name: string) {
				// Elements and shadow roots have no getElementsByName(). Unlike the native list, this one isn't live.
				return wfDocumentElement.querySelectorAll(`[name="${CSS.escape(name)}"]`);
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
				return styleSheets;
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
				return iframeDocumentEvents.has(event?.type)
					? nativeDispatchEvent.call(iframeDocument, event)
					: wfDocumentElement.dispatchEvent(event);
			},
		},

		// jQuery runs the scripts that it inserts only if the document contains them.
		contains: {
			value(node: Node | null) {
				return node === iframeDocument || node === iframeDocument.doctype || reframedShadowRoot.contains(node);
			},
		},

		childElementCount: {
			get() {
				return wfDocumentElement.childElementCount;
			},
		},

		hasChildNodes: {
			value() {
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
				return wfDocumentElement.getElementsByTagName(`${tagName}`.replace(/^(html|head|body)$/i, 'wf-$1'));
			},
		},
		scripts: {
			get: () => getHtmlElementsByTagName('script'),
		},
		images: {
			get: () => getHtmlElementsByTagName('img'),
		},
		forms: {
			get: () => getHtmlElementsByTagName('form'),
		},
		embeds: {
			get: () => getHtmlElementsByTagName('embed'),
		},
		plugins: {
			get: () => getHtmlElementsByTagName('embed'),
		},
		links: {
			get: () => wfDocumentElement.querySelectorAll('a[href],area[href]'),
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
		TreeWalker: { prototype: treeWalkerPrototype },
		NodeIterator: { prototype: nodeIteratorPrototype },
	} = iframeWindow;
	patchMembers(iframeDocument, {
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

	// Create an element within iframeDocument if it could be a custom element defined only in the iframe context: its name
	// contains a dash, or the `is` option names the definition of a customized built-in element.
	const getDocumentToCreateElement = (tagName: string, options?: string | ElementCreationOptions | null) =>
		tagName.includes('-') || (typeof options === 'object' && options?.is) ? iframeDocument : mainDocument;

	patchMembers(iframeDocument, {
		createElement: {
			value: function createElement(...[tagName, options]: Parameters<Document['createElement']>) {
				const element = Document.prototype.createElement.apply(
					getDocumentToCreateElement(tagName, options),
					arguments as any,
				);
				return adoptStyleSheetOf(element);
			},
		},
		createElementNS: {
			value: function createElementNS(...[namespaceURI, tagName, options]: Parameters<Document['createElementNS']>) {
				const element = Document.prototype.createElementNS.apply(
					namespaceURI === 'http://www.w3.org/1999/xhtml' ? getDocumentToCreateElement(tagName, options) : mainDocument,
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

	// The events that the browser dispatches on the iframe's window or document, because that's where the fragment's
	// scripts run. Listeners for them aren't retargeted.
	const iframeWindowEvents = new Set([
		'DOMContentLoaded',
		'beforeunload',
		'error',
		'hashchange',
		'load',
		'message',
		'messageerror',
		'pagehide',
		'pageshow',
		'popstate',
		'rejectionhandled',
		// the browser tells every document of the origin but the one that stored, which is the iframe's for the fragment
		'storage',
		'unhandledrejection',
		'unload',
	]);
	const iframeDocumentEvents = new Set(['DOMContentLoaded', 'readystatechange', 'visibilitychange']);

	// Some of these also happen in the main document: a nested iframe of the fragment posts messages to its parent, which
	// is the main window, the host page can change the hash, and violations are reported on the elements that cause them.
	const mainDocumentEventsToo = new Set(['hashchange', 'message', 'messageerror', 'securitypolicyviolation']);

	const isIframeEvent = (target: EventTarget, eventName: string) =>
		(target === iframeWindow && iframeWindowEvents.has(eventName)) ||
		(target === iframeDocument && iframeDocumentEvents.has(eventName));

	// A browser reports what a listener throws to the window of the realm that the listener is an object of, whatever
	// target it's registered on. The functions below that stand in for a listener of the fragment are functions of the
	// host realm. So each of them is registered as the `handleEvent()` of an object of the fragment realm: the fragment's
	// `error` listeners and `window.onerror` then get what a listener of its window or document throws, and those of the
	// app shell don't.
	// Catching the error and passing it to the fragment's `reportError()` instead would keep it from the zone of a
	// fragment that uses zone.js, which calls these functions. And a function made by the fragment realm's `bind()`
	// reports to the host realm in Chromium.
	const FragmentRealmObject = iframeWindow.Object;
	const toFragmentRealmListener = (handleEvent: EventListener): EventListenerObject =>
		Object.assign(new FragmentRealmObject(), { handleEvent });

	// The load and error events of the elements in the iframe are dispatched again on the elements they were copied from,
	// so capturing listeners on the window must not get the original events too.
	const windowOnlyListeners = new WeakMap<EventListenerOrEventListenerObject, EventListenerObject>();
	const getWindowOnlyListener = (listener: EventListenerOrEventListenerObject) => {
		let windowOnlyListener = windowOnlyListeners.get(listener);
		if (!windowOnlyListener) {
			windowOnlyListener = toFragmentRealmListener((event) => {
				if (event.target !== iframeWindow && event.target !== iframeDocument) return;
				if (typeof listener === 'function') listener.call(event.currentTarget!, event);
				else listener.handleEvent(event);
			});
			windowOnlyListeners.set(listener, windowOnlyListener);
		}
		return windowOnlyListener;
	};

	// The browser's own methods. The patched ones are on the fragment realm's EventTarget.prototype, like the native ones, so
	// that the fragment's patches go on top. They get the fragment's own window, document and listeners, and never see the
	// app shell's window or document, on which reframed registers listeners too.
	//
	// The fragment's zone.js (Angular uses it for change detection) is such a patch, and a zone can't span two realms. With
	// Angular, a listener that runs outside of the fragment's zone updates component state, but change detection never runs
	// and the view stays stale (issue #272).
	const { addEventListener, removeEventListener } = iframeWindow.EventTarget.prototype;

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
		if (!isWindowOrDocument && !isFromFragment(listener, iframeWindow)) return undefined;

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

	/**
	 * Returns whether other listeners of the event, those of the app shell, could see what this listener patches on it.
	 *
	 * Only the fragment can listen on objects of its own realm, such as an XMLHttpRequest or its window's `load` event, so
	 * their events stay native. Its nodes are in the app shell's document, whichever realm they belong to.
	 */
	const needsIsolation = (target: EventTarget, listener: unknown): listener is EventListenerOrEventListenerObject =>
		isFromFragment(listener, iframeWindow) && ('nodeType' in target || !isFromFragment(target, iframeWindow));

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

	// A listener of the window or the document is registered on more than one target: the fragment's shadow root, and
	// the main window or the iframe's window. With `once: true` the browser would run it once on each of them. So such a
	// listener is registered through a listener of its own, which removes it from all of them before it runs.
	//
	// A browser registers a listener once for an event and a phase, and ignores another addEventListener() call for them,
	// whatever its options are. It can't tell that the listener that stands in for one with `once: true` is the same
	// listener. So this is the list of the listeners that are registered on more than one target.
	type Registration = {
		target: EventTarget;
		eventName: string;
		capture: boolean;
		/** removes the listener without a call of removeEventListener() */
		signal?: AbortSignal | null;
		/** what is registered in place of a listener with `once: true` */
		onceListener?: EventListenerObject;
	};
	const registrations = new WeakMap<EventListenerOrEventListenerObject, Registration[]>();
	const findRegistration = (listeners: Registration[], target: EventTarget, eventName: string, capture: boolean) =>
		listeners.findIndex(
			(registration) =>
				registration.target === target && registration.eventName === eventName && registration.capture === capture,
		);

	// assigned, so that they stay writable, configurable and enumerable like the native methods
	const reframedAddEventListener = imitate(function (
		this: EventTarget | undefined,
		...args: Parameters<EventTarget['addEventListener']>
	) {
		const [eventName, listener, optionsOrCapture] = args;
		// it can be called unbound, in which case the target is the iframe window
		const target = this ?? iframeWindow;

		// the browser ignores a missing listener, and throws for anything else that isn't one
		if (!isListener(listener)) return addEventListener.apply(target, args);

		const listensInIframe = isIframeEvent(target, eventName);
		// The window also gets the error events of elements, if it captures them or if a script dispatched one that bubbles.
		// Load events never reach the window: https://dom.spec.whatwg.org/#document-get-the-parent
		const listensOnlyInIframe = listensInIframe && !mainDocumentEventsToo.has(eventName) && eventName !== 'error';
		const retargetedTarget = listensOnlyInIframe ? undefined : getRetargetedTarget(target, listener);

		if (!listensOnlyInIframe && !retargetedTarget) {
			if (needsIsolation(target, listener)) args[1] = isolateListener(listener);
			mediaQueryLists.onAdd(target, args);
			return addEventListener.apply(target, args);
		}

		// normalize the options object
		let options: AddEventListenerOptions =
			typeof optionsOrCapture === 'boolean' ? { capture: optionsOrCapture } : (optionsOrCapture ?? {});

		// what is registered on the targets for the app's listener
		let appListener = listener;

		// A listener on a single target is the browser's alone, with its options.
		if (retargetedTarget) {
			const capture = !!options.capture;
			let listeners = registrations.get(listener);
			if (listeners) {
				const index = findRegistration(listeners, target, eventName, capture);
				// like the browser, ignore a listener that is registered already for this event and phase
				if (index !== -1 && !listeners[index].signal?.aborted) return;
				if (index !== -1) listeners.splice(index, 1);
			} else {
				registrations.set(listener, (listeners = []));
			}
			const registration: Registration = { target, eventName, capture, signal: options.signal };
			listeners.push(registration);

			if (options.once) {
				appListener = registration.onceListener = toFragmentRealmListener((event) => {
					reframedRemoveEventListener.call(target, eventName, listener, capture);
					if (typeof listener === 'function') listener.call(target, event);
					else listener.handleEvent(event);
				});
				options = { ...options, once: false };
			}
		}

		if (listensInIframe) {
			if (/^(DOMContentLoaded|load|readystatechange)$/.test(eventName)) fragmentDocument.observesEnd = true;
			const isElementEvent = eventName === 'load' || eventName === 'error';
			const iframeListener = isElementEvent ? getWindowOnlyListener(appListener) : appListener;
			addEventListener.call(target, eventName, iframeListener, options);
		} else if (eventName === 'securitypolicyviolation' && (target === iframeWindow || target === iframeDocument)) {
			addEventListener.call(target, eventName, appListener, options);
		}
		if (!retargetedTarget) return;

		// browsers default to passive events for the following events
		// https://dom.spec.whatwg.org/#default-passive-value
		if (
			!('passive' in options) &&
			(eventName === 'mousewheel' || eventName === 'touchstart' || eventName === 'touchmove' || eventName === 'wheel')
		) {
			options = { ...options, passive: true };
		}

		const { reframedTarget, mainTarget, listeners } = retargetedTarget;
		let registered = listeners.get(appListener);
		if (!registered) {
			registered = createListeners(target, appListener);
			listeners.set(appListener, registered);
		}

		addEventListener.call(reframedTarget, eventName, registered.reframedListener, options);

		// the load and error events of the host page's elements aren't the fragment's
		if (listensInIframe && !mainDocumentEventsToo.has(eventName)) return;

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
	}, addEventListener);

	const reframedRemoveEventListener = imitate(function (
		this: EventTarget | undefined,
		...args: Parameters<EventTarget['removeEventListener']>
	) {
		const [eventName, listener, optionsOrCapture] = args;
		// it can be called unbound, in which case the target is the iframe window
		const target = this ?? iframeWindow;

		if (!isListener(listener)) return removeEventListener.apply(target, args);

		const retargetedTarget = getRetargetedTarget(target, listener);
		if (!retargetedTarget) {
			if (needsIsolation(target, listener)) args[1] = isolateListener(listener);
			mediaQueryLists.onRemove(target, args);
			return removeEventListener.apply(target, args);
		}

		// what is registered on the targets for the app's listener
		let appListener = listener;
		const appRegistrations = registrations.get(listener);
		if (appRegistrations) {
			const capture = typeof optionsOrCapture === 'boolean' ? optionsOrCapture : !!optionsOrCapture?.capture;
			const index = findRegistration(appRegistrations, target, eventName, capture);
			if (index !== -1) appListener = appRegistrations.splice(index, 1)[0].onceListener ?? listener;
		}

		if (target === iframeWindow || target === iframeDocument) {
			const isElementEvent = isIframeEvent(target, eventName) && (eventName === 'load' || eventName === 'error');
			const iframeListener = (isElementEvent && windowOnlyListeners.get(appListener)) || appListener;
			removeEventListener.call(target, eventName, iframeListener, optionsOrCapture);
		}

		const { reframedTarget, mainTarget, listeners } = retargetedTarget;
		const registered = listeners.get(appListener);
		// we never added this listener
		if (!registered) return;
		removeEventListener.call(reframedTarget, eventName, registered.reframedListener, optionsOrCapture);
		// remove the main proxy listener from the main target it was registered on
		removeEventListener.call(mainTarget, eventName, registered.mainProxyListener, optionsOrCapture);
	}, removeEventListener);

	iframeWindow.EventTarget.prototype.addEventListener = reframedAddEventListener;
	iframeWindow.EventTarget.prototype.removeEventListener = reframedRemoveEventListener;
	fragmentDocument.reframedAddEventListener = reframedAddEventListener;

	// the same listeners as those of addEventListener('change')
	for (const [method, replacement] of [
		['addListener', reframedAddEventListener],
		['removeListener', reframedRemoveEventListener],
	] as const) {
		mediaQueryListPrototype[method] = imitate(function (
			this: MediaQueryList,
			listener: Parameters<MediaQueryList['addListener']>[0],
		) {
			replacement.call(this, 'change', listener as EventListener | null);
		}, mediaQueryListPrototype[method]);
	}

	// when() of the window and the document adds its listener to the iframe's window or document itself, where the events
	// of the fragment's elements never arrive. So here it adds the listener like addEventListener() above does, with the
	// options that the browser's when() uses: https://wicg.github.io/observable/#event-target-integration
	type Subscriber = { next(event: Event): void; signal: AbortSignal };
	const { Observable } = iframeWindow as { Observable?: new (subscribe: (subscriber: Subscriber) => void) => object };
	if (Observable && 'when' in iframeWindow) {
		const when = function when(this: EventTarget, type: string, options?: { capture?: boolean; passive?: boolean }) {
			const target = this ?? iframeWindow;
			return new Observable((subscriber) => {
				const listenerOptions: AddEventListenerOptions = { capture: !!options?.capture, signal: subscriber.signal };
				if (options?.passive !== undefined) listenerOptions.passive = options.passive;
				reframedAddEventListener.call(target, type, (event) => subscriber.next(event), listenerOptions);
			});
		};
		patchMembers(iframeWindow, { when: { value: when } });
		patchMembers(iframeDocument, { when: { value: when } });
	}

	patchEventHandlerProperties();

	/**
	 * Makes the event handler properties of the window and the document (`window.onresize`, `document.onclick`) handle the
	 * events of the main document. The browser takes care of those for the events that it dispatches in the iframe.
	 */
	function patchEventHandlerProperties() {
		const isRetargeted = (iframeEvents: Set<string>) => (property: string) => {
			const eventName = property.slice(2);
			return !iframeEvents.has(eventName) || mainDocumentEventsToo.has(eventName);
		};
		windowHandlerProperties ??= getEventHandlerProperties(iframeWindow, isRetargeted(iframeWindowEvents));
		documentHandlerProperties ??= getEventHandlerProperties(
			iframeWindow.Document.prototype,
			isRetargeted(iframeDocumentEvents),
		);
		fragmentDocument.retargetedWindowHandlers = windowHandlerProperties;
		for (const [target, properties] of [
			[iframeWindow, windowHandlerProperties],
			// The browser has them on the prototype, but there Chromium takes 1.5 ms to redefine them.
			[iframeDocument, documentHandlerProperties],
		] as const) {
			eventHandlers.set(target, {
				add: reframedAddEventListener.bind(target),
				remove: reframedRemoveEventListener.bind(target),
				toListener: toFragmentRealmListener,
				byProperty: new Map(),
			});
			Object.defineProperties(target, properties);
		}
	}

	// END: EVENT SYSTEM PATCHES
}

type EventHandlers = {
	add: EventTarget['addEventListener'];
	remove: EventTarget['removeEventListener'];
	/** makes the listener that calls a handler one of the fragment realm, whose window gets what the handler throws */
	toListener: (listener: EventListener) => EventListenerObject;
	byProperty: Map<string, { handler: Function | null; listener: EventListenerObject }>;
};

/** The handlers that the code of fragments has set as properties of its window and document. */
const eventHandlers = new WeakMap<EventTarget, EventHandlers>();

// There are more than 200 of these properties, so all fragments share the accessors.
let windowHandlerProperties: PropertyDescriptorMap | undefined;
let documentHandlerProperties: PropertyDescriptorMap | undefined;

function getEventHandlerProperties(object: object, isRetargeted: (property: string) => boolean): PropertyDescriptorMap {
	const properties = Object.keys(object).filter((property) => property.startsWith('on') && isRetargeted(property));
	return Object.fromEntries(
		properties.map((property) => [property, createEventHandlerProperty(property, property.slice(2))]),
	);
}

function createEventHandlerProperty(property: string, eventName: string): PropertyDescriptor {
	return {
		configurable: true,
		enumerable: true,
		get(this: EventTarget) {
			return eventHandlers.get(this)?.byProperty.get(property)?.handler ?? null;
		},
		set(this: EventTarget, value: unknown) {
			const handlers = eventHandlers.get(this);
			if (!handlers) return;
			const newHandler =
				typeof value === 'function' || (typeof value === 'object' && value) ? (value as Function) : null;
			let state = handlers.byProperty.get(property);
			if (!state) {
				if (!newHandler) return;
				const listener = handlers.toListener((event: Event) => {
					const { handler } = state!;
					if (typeof handler === 'function' && handler.call(this, event) === false) event.preventDefault();
				});
				handlers.byProperty.set(property, (state = { handler: null, listener }));
			}
			// like the browser, keep the position among the other listeners while the handler is replaced by another one
			if (newHandler && !state.handler) handlers.add(eventName, state.listener);
			if (!newHandler && state.handler) handlers.remove(eventName, state.listener);
			state.handler = newHandler;
		},
	};
}

/**
 * Whether the browser renders the document of this window.
 *
 * Firefox doesn't render the document of an iframe that isn't displayed, such as the hidden iframe of a fragment, and
 * what needs rendering doesn't work there: computed styles are empty, and the timeline of the document stands still.
 * Its `getSelection()` then returns null, which costs nothing to find out. Other browsers return a Selection.
 * https://developer.mozilla.org/en-US/docs/Web/API/Window/getSelection#return_value
 */
function isRendered(window: Window) {
	return window.getSelection() !== null;
}

const styleSheetAdopters = new WeakMap<Document, () => void>();

/**
 * Makes the style sheets that are in the fragment's DOM inherit from the fragment's CSSStyleSheet.prototype.
 */
export function adoptStyleSheets(iframeDocument: Document) {
	styleSheetAdopters.get(iframeDocument)?.();
}

const reframedReferencesSymbol = Symbol('reframed:references');

/** Makes the members of a subclass look like native ones. For example, zone.js finds only enumerable members. */
function copyMembers(base: Function, subclass: Function) {
	// the build shortens the names of our classes
	for (const key of ['name', 'length'] as const) {
		Object.defineProperty(subclass, key, { value: base[key], configurable: true });
	}
	for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(base.prototype))) {
		if (name === 'constructor') continue;
		const override = Object.getOwnPropertyDescriptor(subclass.prototype, name);
		Object.defineProperty(
			subclass.prototype,
			name,
			override ? { ...override, enumerable: descriptor.enumerable } : descriptor,
		);
	}
}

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
