import { getPosition, HtmlMirror } from './html-mirror';
import { handleEmptyParserScript, prepareParsedElement } from './script-execution';
import {
	canRun,
	escapeHtml,
	getScriptKind,
	getScriptUrl,
	isEmptyScript,
	isHtmlElement,
	isParserBlocking,
	isScript,
	serializeScript,
} from './scripts';
import type { ScriptElement } from './scripts';
import { delayLoadEvent, trackImages } from './load-event';
import { trackResourceEvents } from './resource-events';
import { stylesheetSettled } from './stylesheets';
import { Preloader } from './preloader';
import { WebFragmentError } from './utils/web-fragment-error';

/**
 * Runs a fragment's scripts in the document of its hidden iframe, with the browser's own html parser.
 *
 * The parser of the iframe's document stays open while the fragment's html is parsed, and each script of the html is
 * written into it when it's its turn. So the browser itself decides when each script runs, and which ones don't. See
 * SCRIPT-EXECUTION.md.
 */
export class FragmentDocument {
	readonly document: Document;
	readonly window: Window & typeof globalThis;
	readonly #root: ShadowRoot;
	readonly #wfDocumentElement: HTMLElement;
	readonly #signal: AbortSignal;

	readonly #native: Pick<Document, 'open' | 'write' | 'close' | 'getElementById'>;
	readonly #getCurrentScript: () => ScriptElement | null;
	readonly #setTimeout: (callback: () => void) => void;
	readonly #addEventListener: EventTarget['addEventListener'];
	#trustedHtml: (html: string) => string = (html) => html;
	#trustedScript: (code: string) => string = (code) => code;

	/** The script in the fragment's DOM for each of its copies in the iframe. */
	readonly #originals = new WeakMap<Element, Element>();
	/** The script that is being written into the parser, whose copy isn't known yet. */
	#writing: WrittenScript | undefined;
	/** An inline script of the html, from the time it starts until its microtasks ran. */
	#inlineScript: { script: ScriptElement; input: HtmlInput; blockingCopy?: Element } | undefined;
	/** The external scripts that a parser waits for, by their copy. */
	readonly #blockingScripts = new WeakMap<Element, WrittenScript>();
	/** The external script whose load or error event is being dispatched while the parser waits for it. */
	#settlingCopy: Element | undefined;
	/** A script that ran while it was written, until its load event, because its microtasks run only after we return. */
	#ranCopy: Element | undefined;
	#markCount = 0;
	/** Whether the fragment has a Content-Security-Policy, which could block the scripts of our own. */
	#hasContentSecurityPolicy: boolean;
	/** The nonce of the fragment's scripts. */
	#nonce = '';
	/** Whether the fragment listens to the events that the browser fires when it closes the parser. */
	observesEnd = false;
	/** Whether the browser still has to run deferred scripts after the parser is closed. */
	#hasDeferredScripts = false;
	/** Whether the browser runs the deferred scripts now, or is done with them. */
	#deferredScriptsDone = false;
	#stream: HtmlInput | undefined;

	/** The html that replaces the document, after the fragment called `document.open()`. */
	#replacement: HtmlInput | undefined;
	#opened = false;

	#event: Event | undefined;

	/** The event in the fragment's DOM whose listeners run now. */
	get currentEvent(): Event | undefined {
		return this.#event?.eventPhase ? this.#event : undefined;
	}

	set currentEvent(event: Event) {
		this.#event = event;
	}

	/** Called whenever the document was opened, which removes all event listeners from it and its window. */
	onOpen: (() => void) | undefined;

	constructor(
		iframe: HTMLIFrameElement,
		{ root, wfDocumentElement, signal }: { root: ShadowRoot; wfDocumentElement: HTMLElement; signal: AbortSignal },
	) {
		this.document = iframe.contentDocument!;
		this.window = iframe.contentWindow as Window & typeof globalThis;
		this.#root = root;
		this.#wfDocumentElement = wfDocumentElement;
		this.#signal = signal;
		trackResourceEvents(root, signal);
		trackImages(root, signal);

		// captured before they are patched
		const { open, write, close, getElementById } = this.document;
		this.#native = {
			open: open.bind(this.document) as Document['open'],
			write: write.bind(this.document),
			close: close.bind(this.document),
			getElementById: getElementById.bind(this.document),
		};
		this.#getCurrentScript = Object.getOwnPropertyDescriptor(
			this.window.Document.prototype,
			'currentScript',
		)!.get!.bind(this.document);

		this.#setTimeout = this.window.setTimeout.bind(this.window);
		this.#addEventListener = this.window.EventTarget.prototype.addEventListener;
		// added by the gateway, see middleware/web.ts
		this.#hasContentSecurityPolicy = this.document.querySelector('meta[name="web-fragments:csp"]') !== null;

		const { trustedTypes } = this.window as { trustedTypes?: { createPolicy: Function } };
		try {
			const policy = trustedTypes?.createPolicy('web-fragments', {
				createHTML: (html: string) => html,
				createScript: (code: string) => code,
			});
			if (policy) {
				this.#trustedHtml = (html) => policy.createHTML(html);
				this.#trustedScript = (code) => policy.createScript(code);
			}
		} catch {
			// The fragment's Content-Security-Policy doesn't allow the policy. That matters only if it also requires trusted
			// types, and then the first write throws.
		}
	}

	/**
	 * Opens the parser. Must be called before anything else uses the document, because it removes all event listeners.
	 */
	async open(): Promise<void> {
		// A document that's opened by code of another document gets the url of that one, so let the iframe call it.
		const { window } = this;
		const open: () => void = window.Function.prototype.bind.call(this.document.open, this.document);
		window.setTimeout(open);
		await new Promise((resolve) => window.setTimeout(resolve));
		try {
			this.#write('');
		} catch (error) {
			throw new WebFragmentError(
				`The Content-Security-Policy in the fragment's fragmentRealmHeaders requires Trusted Types, but its trusted-types ` +
					`directive doesn't allow the policy that Web Fragments needs. Add 'web-fragments' to the directive.`,
				{ cause: error },
			);
		}
		this.#start();
	}

	#start() {
		this.#write('<!DOCTYPE html><head></head><body>');
		this.#opened = true;
		this.#deferredScriptsDone = false;
		this.observesEnd = false;
		// Listen in the capture phase on the document, because a script from the cache can settle while it's written.
		for (const type of ['load', 'error'] as const) {
			nativeAddEventListener.call(this.document, type, (event) => this.#onCopySettled(event), { capture: true });
		}
		const onViolation = (event: Event) => this.#onViolation(event as SecurityPolicyViolationEvent);
		nativeAddEventListener.call(this.document, 'securitypolicyviolation', onViolation, { capture: true });
		const onDeferredScriptsDone = () => (this.#deferredScriptsDone = true);
		nativeAddEventListener.call(this.window, 'DOMContentLoaded', onDeferredScriptsDone, { capture: true });
		// Firefox and WebKit don't fire pageshow for a document that was opened by a script.
		const { window } = this;
		let isShown = false;
		nativeAddEventListener.call(window, 'pageshow', () => (isShown = true), { capture: true, once: true });
		const onLoad = async (event: Event) => {
			if (event.target !== this.document) return;
			await nextTask();
			// A listener of the load event can make the app shell remove the fragment, and a window that left its iframe has
			// no `PageTransitionEvent` in Chromium.
			if (isShown || !this.document.defaultView) return;
			window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: false }));
		};
		nativeAddEventListener.call(window, 'load', (event) => void onLoad(event));
		this.onOpen?.();
	}

	#write(html: string) {
		this.#native.write(this.#trustedHtml(html));
	}

	/** Parses the html that the parser reads from the network. */
	stream(): HtmlInput {
		return (this.#stream = this.#createStream());
	}

	#createStream(): HtmlInput {
		const input = this.#createInput(this.#wfDocumentElement);
		let preloader: Preloader | undefined;
		input.onWaiting = (html, elements = []) => {
			preloader ??= this.createPreloader();
			for (const element of elements) preloader.preload(element);
			preloader.scan(html);
		};
		return input;
	}

	get #sourceOptions() {
		return {
			fragmentWindow: this.window,
			trustedHtml: (html: string) => this.#trustedHtml(html),
			onElement: (element: Element) => prepareParsedElement(element, this, true),
			onRootAttributes: (element: Element) => this.#addRootAttributes(element),
		};
	}

	/** Like the browser's parser, adds the attributes of another html or body tag to the element that exists already. */
	#addRootAttributes(element: Element) {
		const root = this.#wfDocumentElement.querySelector(`wf-${element.localName}`);
		for (const { name } of element.attributes) {
			if (root && !root.hasAttribute(name)) root.setAttribute(name, element.getAttribute(name)!);
		}
	}

	/** Creates a preloader for the scripts, stylesheets and images in html that waits to be parsed. */
	createPreloader(): Preloader {
		return new Preloader(this, this.#root, this.#sourceOptions);
	}

	#createInput(target: Node, script?: ScriptElement): HtmlInput {
		// the script can move or remove itself before it writes
		const position = script && getPosition(script, target);
		return new HtmlInput({
			runScript: (input, script) => this.runParserScript(script, input),
			runWrittenScript: (input, script) => this.runWrittenScript(script, input),
			endOfTask: () => this.#endOfTask(),
			onInlineScriptDone: (script) => this.endInlineScript(script),
			onEmptyScript: (script) => handleEmptyParserScript(script, this),
			createMirror: () => new HtmlMirror(target, { ...this.#sourceOptions, position }),
			signal: this.#signal,
		});
	}

	/**
	 * Closes the parser, unless `document.open()` has replaced the document meanwhile. The browser then runs the deferred
	 * scripts, and fires DOMContentLoaded and load.
	 */
	close(root: ShadowRoot = this.#root) {
		if (!this.#opened || this.#replacement) return;
		this.#opened = false;
		delayLoadEvent(this, root, this.#signal);
		// Nobody can tell the difference if nothing of the fragment runs when the parser ends.
		const { window, document } = this;
		const hasHandler = this.observesEnd || window.onload || document.onreadystatechange;
		if (!this.#hasDeferredScripts && !hasHandler) this.#native.close();
		else if (this.#hasContentSecurityPolicy && !this.#nonce) this.#closeInThisTask();
		else this.#closeInParserTask();
	}

	/**
	 * Closes the parser while it's parsing in a task of its own. When we close it, all that the browser does at the end
	 * happens inside of our call, and no microtask runs until then: those of the deferred scripts and of the
	 * DOMContentLoaded listeners would run too late, in WebKit even after the load event.
	 *
	 * After it has waited for an external script the parser continues without us. That must be a blob, because browsers can
	 * run scripts from `data:` urls and from the cache right away.
	 */
	#closeInParserTask() {
		const { document } = this;
		const elements: Element[] = [];
		const listener = ({ type, target }: Event) => {
			const element = target as Element;
			if (element.localName === 'script' && element.id === CLOSING_SCRIPT_ID) {
				elements.push(element);
				if (type === 'error') {
					// a Content-Security-Policy that we don't know about has blocked it
					removeListeners();
					this.#closeInThisTask();
				} else if (!isGecko) {
					this.#native.close();
				}
			} else if (element.localName === 'iframe' && element.previousElementSibling === elements[0]) {
				// Firefox runs the load event of a script outside of the parser, but the one of an iframe inside
				elements.push(element);
				this.#native.close();
			} else {
				return;
			}
			if (type === 'load' && isGecko && elements.length < 2) return;
			removeListeners();
			elements.forEach((element) => nativeRemove.call(element));
		};
		const removeListeners = () => {
			nativeRemoveEventListener.call(document, 'load', listener, { capture: true });
			nativeRemoveEventListener.call(document, 'error', listener, { capture: true });
		};
		nativeAddEventListener.call(document, 'load', listener, { capture: true });
		nativeAddEventListener.call(document, 'error', listener, { capture: true });
		emptyScriptUrl ??= URL.createObjectURL(new Blob([], { type: 'text/javascript' }));
		const nonce = this.#nonce && ` nonce="${escapeHtml(this.#nonce)}"`;
		this.#write(`<script id="${CLOSING_SCRIPT_ID}" src="${emptyScriptUrl}"${nonce}></script>`);
		if (isGecko) this.#write('<iframe></iframe>');
	}

	#closeInThisTask() {
		// Chromium sets `readyState` to complete as soon as we close the parser, although the deferred scripts didn't run yet,
		// except if the parser is busy. Firefox gets it right, but its parser never ends if it's closed while it's busy.
		if (this.#hasDeferredScripts && !isGecko) {
			closeWhileParsing(this.document, (html) => this.#write(html), this.#native.close);
			nativeRemove.call(this.#elements.body.lastElementChild);
		} else {
			this.#native.close();
		}
	}

	/** Whether any script runs only once the parser is closed. */
	get hasDeferredScripts(): boolean {
		return this.#hasDeferredScripts;
	}

	/** Whether `document.open()` has replaced the html that the fragment consisted of. */
	get isReplaced(): boolean {
		return this.#replacement !== undefined;
	}

	/**
	 * Runs scripts that the browser's parser has inserted into the fragment's DOM already (a pierced fragment).
	 *
	 * @returns a promise that resolves when the script ran, and what it wrote is parsed
	 */
	async runExistingScript(script: ScriptElement): Promise<void> {
		const target = this.#wfDocumentElement.contains(script) ? this.#wfDocumentElement : nativeGetRootNode.call(script);
		const input = this.#createInput(target, script);
		const done = getScriptUrl(script) === null ? this.#endOfTask() : undefined;
		await (this.runParserScript(script, input) ?? done);
		this.endInlineScript(script);
		if (!this.isReplaced) await input.end();
	}

	/**
	 * Writes a script into the iframe's parser, which runs it now, or later if it's an async, deferred or module script.
	 *
	 * @param html the script as html, if it could have changed since it was inserted
	 * @returns a promise if the parser waits for the script before it continues, which resolves once the script ran
	 */
	runParserScript(
		script: ScriptElement,
		input: HtmlInput,
		{ startTag, endTag } = serializeScript(script),
	): Promise<void> | undefined {
		const external = getScriptUrl(script) !== null;
		const { body } = this.#elements;
		const previousElement = body.lastElementChild;
		const previousWriting = this.#writing;
		const previousInline = this.#inlineScript;

		// If the mark isn't parsed right away, then the parser waits for the script.
		const mark = external ? `wf-mark-${++this.#markCount}` : undefined;
		const writing: WrittenScript = (this.#writing = { script, input });
		if (!external && getScriptKind(script) === 'classic') this.#inlineScript = { script, input };
		try {
			if (mark) {
				// WebKit scans what we write for preloads as soon as the parser waits, and could load the script twice.
				this.#write(startTag);
				this.#write(`${endTag}<wf-mark id="${mark}"></wf-mark>`);
			} else {
				this.#write(startTag + endTag);
			}
		} finally {
			this.#writing = previousWriting;
			// The microtasks of a script run after we return, unless the script was written by another one.
			if (previousInline) this.#inlineScript = previousInline;
		}

		const element = previousElement ? previousElement.nextElementSibling : body.firstElementChild;
		const copy = element && (isScript(element) ? element : element.querySelector('script'));
		if (copy) {
			this.#originals.set(copy, script);
			// The browser has read the attribute already. WebKit makes async scripts wait for the end of the html until the page
			// was painted, which never happens in a hidden iframe. It checks the attribute again for that.
			copy.removeAttribute('async');
		}

		if (script.nonce) this.#nonce = script.nonce;
		if (getScriptKind(script) === 'module' || script.hasAttribute('defer')) this.#hasDeferredScripts = true;
		if (!mark || !copy) return undefined;

		const isBlocking = !this.#removeMark(mark);
		if (!isBlocking && !writing.settledWith) return undefined;
		this.#blockingScripts.set(copy, writing);
		return new Promise((resolve) => {
			const continueParsing = async () => {
				// the parser continues after the event
				await nextTask();
				if (isBlocking && !this.#removeMark(mark)) await this.#markParsed(mark);
				resolve();
			};
			writing.onSettled = () => void continueParsing();
			// A script from the cache ran while it was written, but its microtasks still have to run before the event.
			if (writing.settledWith) {
				this.#ranCopy = copy;
				void nextTask().then(() => this.#dispatchSettled(copy, writing.settledWith!));
			}
		});
	}

	/**
	 * Runs an external script that another script wrote, after that script ended with its microtasks and its load event.
	 */
	async runWrittenScript(script: ScriptElement, input: HtmlInput): Promise<void> {
		const html = serializeScript(script);
		const writer = this.#writing;
		do await nextTask();
		while (writer?.settledWith && !writer.isSettled && !this.#signal.aborted);
		await this.runParserScript(script, input, html);
	}

	/**
	 * Must be called before an inline script runs. Resolves after the script's microtasks, but before any timer that the
	 * script starts. Timers can overtake messages, and are throttled in background tabs.
	 */
	#endOfTask(): Promise<void> {
		return (
			endOfMicrotasks() ??
			new Promise((resolve) => {
				this.#setTimeout(resolve);
				void nextTask().then(resolve);
			})
		);
	}

	/** Must be called after an inline script and its microtasks ran. */
	endInlineScript(script: ScriptElement) {
		if (this.#inlineScript?.script === script) this.#inlineScript = undefined;
	}

	/** The real elements of the iframe's document, as `document.head` and `document.body` are patched. */
	get #elements(): { body: HTMLElement; head: HTMLElement } {
		const root = nativeFirstElementChild.call(this.document) as HTMLElement;
		const head = root.firstElementChild as HTMLElement;
		// not the last child, because delayLoadEvent() can have added an element after the body
		return { head, body: head.nextElementSibling as HTMLElement };
	}

	/**
	 * Resolves in a task after the parser has reached the mark, and removes it, or when the fragment is removed.
	 *
	 * The parser never gets there if `window.stop()` has ended it, and browsers don't agree on how to tell: `readyState` is
	 * `complete` in Chromium then, `interactive` in Firefox, and still `loading` in WebKit. So this doesn't look again and
	 * again, which would keep the browser busy until the fragment is removed.
	 */
	async #markParsed(id: string): Promise<void> {
		await new Promise<void>((resolve) => {
			const done = () => {
				observer.disconnect();
				this.#signal.removeEventListener('abort', done);
				resolve();
			};
			const observer = new MutationObserver(() => {
				if (this.#removeMark(id)) done();
			});
			observer.observe(this.document, { childList: true, subtree: true });
			this.#signal.addEventListener('abort', done);
			if (this.#signal.aborted) done();
		});
		await nextTask();
	}

	#removeMark(id: string): boolean {
		const mark = this.#native.getElementById(id);
		mark?.remove();
		return !!mark;
	}

	/**
	 * Runs a copy of a script that the fragment's code inserted.
	 *
	 * @param run what makes the browser run it, by default inserting it
	 */
	runInsertedScript(
		script: ScriptElement,
		copy: ScriptElement,
		run = () => void nativeAppendChild.call(this.#elements.head, copy),
	) {
		if (!this.#originals.has(copy)) this.#keepZone(copy);
		this.#originals.set(copy, script);
		// If the inserting script can write, then so can an inline script that it inserts.
		const outer = this.#activeInput();
		const previousInline = this.#inlineScript;
		if (outer) this.#inlineScript = { script, ...outer };
		try {
			run();
		} finally {
			this.#inlineScript = previousInline;
		}
	}

	/**
	 * Makes `script.onload` and `script.onerror` run in the zone.js zone that inserts the script. zone.js would patch these
	 * properties, but only finds those of the fragment's realm, and not of the elements in the fragment's DOM.
	 */
	#keepZone(copy: ScriptElement) {
		const { addEventListener } = this.window.EventTarget.prototype;
		if (addEventListener === this.#addEventListener) return;
		this.#copiesInZones.add(copy);
		for (const type of ['load', 'error']) {
			addEventListener.call(copy, type, () => this.#dispatchSettled(copy, type));
		}
	}

	readonly #copiesInZones = new WeakSet<Element>();

	/** Relates another element in the iframe, such as a preload link, to the one it was copied from. */
	insertCopy(original: Element, copy: Element) {
		this.#originals.set(copy, original);
		const insert = () => void nativeAppendChild.call(this.#elements.head, copy);
		// Firefox cancels prefetches when any document starts to load, and #closeInParserTask() loads one there.
		const isPrefetch = isHtmlElement(copy, 'link') && (copy as HTMLLinkElement).relList.contains('prefetch');
		if (isGecko && isPrefetch && this.document.readyState !== 'complete') {
			nativeAddEventListener.call(this.window, 'load', insert, { once: true });
		} else {
			insert();
		}
	}

	insertPreload(link: HTMLLinkElement) {
		nativeAppendChild.call(this.#elements.head, link);
	}

	/**
	 * Returns the element in the fragment's DOM that an element in the iframe stands for.
	 */
	getOriginal(copy: Element): Element | undefined {
		const original = this.#originals.get(copy);
		if (original || !this.#writing || !isScript(copy)) return original;
		this.#originals.set(copy, this.#writing.script);
		// Browsers run an external script right away if they have loaded it already, and it can write too.
		if (getScriptUrl(copy) !== null) this.#blockingScripts.set(copy, this.#writing);
		return this.#writing.script;
	}

	#onCopySettled({ type, target }: Event) {
		const copy = target as Element;
		if (target === this.document || this.#copiesInZones.has(copy)) return;
		const original = this.getOriginal(copy);
		if (this.#writing && original === this.#writing.script) this.#writing.settledWith = type;
		else this.#dispatchSettled(copy, type);
	}

	/** Dispatches the load or error event of a copy on the original. */
	#dispatchSettled(copy: Element, type: string) {
		const blockingScript = this.#blockingScripts.get(copy);
		if (blockingScript) this.#settlingCopy = copy;
		this.#ranCopy = undefined;
		try {
			this.getOriginal(copy)?.dispatchEvent(new this.window.Event(type));
		} finally {
			this.#settlingCopy = undefined;
		}
		if (!blockingScript) return;
		blockingScript.isSettled = true;
		blockingScript.onSettled?.();
	}

	/** Dispatches the violation of a script's copy on the script. */
	#onViolation(event: SecurityPolicyViolationEvent) {
		const original = this.getOriginal(event.target as Element);
		if ((event.target as Element).id === CLOSING_SCRIPT_ID) event.stopImmediatePropagation();
		if (!original?.isConnected) return;
		event.stopImmediatePropagation();
		// the event has all the properties that its constructor takes
		original.dispatchEvent(new this.window.SecurityPolicyViolationEvent(event.type, event));
	}

	get currentScript(): ScriptElement | null {
		const copy = this.#getCurrentScript() ?? (this.#ranCopy as ScriptElement | undefined);
		const script = copy ? (this.getOriginal(copy) as ScriptElement | undefined) : this.#inlineScript?.script;
		if (!script || (script.getAttribute('type') ?? '').trim().toLowerCase() === 'module') return null;
		// it's null for scripts in a shadow tree
		const root = nativeGetRootNode.call(script);
		const isInShadowTree = root !== this.#root && root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root;
		return isInShadowTree ? null : script;
	}

	/**
	 * The html that `document.write()` adds to, or undefined if the parser isn't waiting for the script that calls it.
	 */
	#activeInput(): { input: HtmlInput; blockingCopy?: Element } | undefined {
		const copy = this.#getCurrentScript() ?? this.#settlingCopy ?? this.#ranCopy;
		if (copy) this.getOriginal(copy);
		const blockingScript = copy && this.#blockingScripts.get(copy);
		if (blockingScript) return { input: blockingScript.input, blockingCopy: copy };
		if (copy && getScriptUrl(copy as ScriptElement) !== null) return undefined;
		return this.#inlineScript && { input: this.#inlineScript.input, blockingCopy: this.#inlineScript.blockingCopy };
	}

	/**
	 * Compiles the code of an event handler attribute like the browser does for an element of the fragment's realm.
	 *
	 * The browser compiles the attribute of an element in the iframe, so that the Content-Security-Policy applies. The code
	 * can use the properties of the element and of its form like variables, which are looked up in the real ones.
	 *
	 * @returns the handler, or null if the code has a syntax error, if the Content-Security-Policy blocks it, or if the
	 * fragment was destroyed
	 */
	compileEventHandler(element: Element, attribute: string, code: string): EventListener | null {
		// The DOM of a fragment outlives its iframe, and nothing runs for a fragment that is gone. Its window has no
		// policy for Trusted Types in WebKit, which throws, and the browser would then run the attribute in the host realm.
		if (!this.document.defaultView) return null;
		const { Document, Object: FragmentObject } = this.window as Window & typeof globalThis;
		const create = ({ namespaceURI, localName }: Element) =>
			Document.prototype.createElementNS.call(this.document, namespaceURI, localName);
		const copy = create(element);
		const form = (element as HTMLInputElement).form;
		const formCopy = form && copy.localName !== 'form' ? create(form) : null;
		if (formCopy) nativeAppendChild.call(formCopy, copy);
		copy.setAttribute(attribute, this.#trustedScript(code));

		const getHandler = findGetter(copy, attribute);
		if (formCopy) Object.setPrototypeOf(formCopy, forwardTo(form!, FragmentObject));
		Object.setPrototypeOf(copy, forwardTo(element, FragmentObject));
		return getHandler?.call(copy) ?? null;
	}

	/**
	 * Copies an element that configures its document into the iframe's document too. The url of the document's base and its
	 * policies apply to what the fragment's code does.
	 */
	applyToDocument(element: HTMLElement) {
		if (this.#originalsInHead.has(element)) return;
		this.#originalsInHead.add(element);
		if (element.localName === 'meta') this.#hasContentSecurityPolicy = true;
		nativeAppendChild.call(this.#elements.head, this.document.importNode(element, true));
	}

	readonly #originalsInHead = new WeakSet<Element>();

	/** Sets a handler of the window, from an attribute of the fragment's body element. */
	setWindowEventHandler(attribute: string, code: string) {
		const { body } = this.#elements;
		body.setAttribute(attribute, this.#trustedScript(code));
		if (!Object.hasOwn(this.retargetedWindowHandlers, attribute)) return;
		// The main window has the events of this one, so the patched property of the window must have the handler.
		const handler = Reflect.get(body, attribute);
		body.removeAttribute(attribute);
		// Firefox keeps the handler of an attribute that is removed
		Reflect.set(body, attribute, null);
		Reflect.set(this.window, attribute, handler);
	}

	/** The event handler properties of the window that are patched. */
	retargetedWindowHandlers: object = {};

	/** Gives the iframe a name that no other frame has. */
	setUniqueName(): { name: string; restore: () => void } {
		const { name: previousName } = this.window;
		const name = `wf:javascript-url:${++uniqueNameCount}`;
		this.window.name = name;
		return { name, restore: () => (this.window.name = previousName) };
	}

	/** Implements `document.write()`, and `document.writeln()` with a line feed. */
	write(strings: unknown[], lineFeed = '') {
		const html = this.#checkHtml(strings) + lineFeed;
		const active = this.#activeInput();
		if (active) {
			active.input.write(html, active.blockingCopy);
			return;
		}
		if (this.#ignoresWrites()) return;
		if (!this.#replacement) this.openReplacement();
		this.#replacement?.write(html);
	}

	/**
	 * Applies the fragment's Trusted Types policy to html that isn't trusted yet: the browser throws if it requires trusted
	 * types, or lets the default policy change the html.
	 */
	#checkHtml(strings: unknown[]): string {
		const { TrustedHTML } = this.window as { TrustedHTML?: Function & { prototype: object } };
		const html = strings.map(String).join('');
		if (!TrustedHTML || strings.every((value) => value instanceof TrustedHTML)) return html;
		// This attribute is checked in the same way, and isn't parsed until the iframe is connected.
		this.#uncheckedHtml ??= this.window.Document.prototype.createElement.call(
			this.document,
			'iframe',
		) as HTMLIFrameElement;
		this.#uncheckedHtml.srcdoc = html;
		return this.#uncheckedHtml.srcdoc;
	}

	#uncheckedHtml: HTMLIFrameElement | undefined;

	/**
	 * Browsers ignore writes of external and module scripts that the parser doesn't wait for, because they would replace the
	 * page: https://html.spec.whatwg.org/multipage/dynamic-markup-insertion.html#ignore-destructive-writes-counter
	 *
	 * Nothing tells us that a module is running, so this includes everything that runs together with the deferred scripts.
	 */
	#ignoresWrites(): boolean {
		const copy = this.#getCurrentScript();
		if (copy) return getScriptUrl(copy) !== null;
		const isDispatching = this.window.event?.type === 'readystatechange';
		return !this.#opened && this.#hasDeferredScripts && !this.#deferredScriptsDone && !isDispatching;
	}

	/** Implements `document.open()`, which replaces the document unless the parser waits for the script that calls it. */
	openReplacement() {
		if (this.#activeInput() || this.#replacement) return;
		this.#stream?.abort();
		this.#wfDocumentElement.replaceChildren();
		this.#hasDeferredScripts = false;
		this.#native.open();
		this.#replacement = this.#createStream();
		this.#start();
		// The gateway replaces these elements in the fragment's html, and the parser creates them in any other html.
		this.#replacement.append('<wf-html><wf-head></wf-head><wf-body>');
	}

	/** Implements `document.close()`, which only has an effect after `document.open()`. */
	async closeReplacement() {
		const replacement = this.#replacement;
		if (!replacement) return;
		await replacement.end();
		this.#replacement = undefined;
		this.close();
	}
}

/** A script that was written into the iframe's parser. */
type WrittenScript = {
	script: ScriptElement;
	/** The html that the script adds to with `document.write()`. */
	input: HtmlInput;
	/** The type of the event that the browser fired already while the script was written. */
	settledWith?: string;
	/** Whether its load or error event was dispatched. */
	isSettled?: boolean;
	onSettled?: () => void;
};

type HtmlInputOptions = {
	/** Runs a script, and returns a promise if the parser waits for it. */
	runScript: (input: HtmlInput, script: ScriptElement) => Promise<void> | undefined;
	/** Runs an external script that a running script wrote, once that one ended. */
	runWrittenScript: (input: HtmlInput, script: ScriptElement) => Promise<void>;
	/** Must be called before an inline script runs, and resolves right after the microtasks of the script. */
	endOfTask: () => Promise<void>;
	/** Called once the microtasks of an inline script ran. */
	onInlineScriptDone: (script: ScriptElement) => void;
	/** Called for a script that runs only once code gives it a url or text. */
	onEmptyScript: (script: ScriptElement) => void;
	createMirror: () => HtmlMirror;
	signal: AbortSignal;
};

/**
 * Html that is parsed up to the scripts that the parser waits for, and to which those scripts can add html.
 */
export class HtmlInput {
	readonly #options: HtmlInputOptions;
	#mirror: HtmlMirror | undefined;

	/** The html that isn't parsed yet. */
	#pending = '';
	/** Where `document.write()` inserts html, as the number of characters after it. */
	#insertionPoint = 0;
	/** The external script that the insertion point belongs to. */
	#writer: Element | undefined;
	#waitingFor: object | undefined;
	/** The value of `#waitingFor` while it waits for an external script, which can write. */
	#waitsForWriter: object | undefined;
	/** The same, but only if that script ran already, so that it can write only in its load event and its microtasks. */
	#waitsForWriterEvent: object | undefined;
	/** Whether it only waits for the microtasks of an inline script, which can still write. */
	#waitsForMicrotasks = false;
	#aborted = false;
	#ended = false;
	#done = Promise.withResolvers<void>();

	/**
	 * Called when the parser starts to wait, with all the html that isn't parsed yet, and the elements that are parsed but
	 * not in the fragment's DOM. Then it's called with any html that arrives.
	 */
	onWaiting: ((html: string, elements?: Element[]) => void) | undefined;
	#reportedAsWaiting = false;

	constructor(options: HtmlInputOptions) {
		this.#options = options;
	}

	/** Adds html at the end, such as the next chunk of a response. */
	append(html: string) {
		this.#pending += html;
		if (this.#writer) this.#insertionPoint += html.length;
		if (this.#reportedAsWaiting) this.onWaiting?.(html);
		if (!this.#waitingFor) this.#parse(0);
	}

	/**
	 * Ends the html.
	 *
	 * @returns a promise that resolves once all of it is parsed, and the scripts that the parser waits for ran
	 */
	end(): Promise<void> {
		this.#ended = true;
		if (!this.#mirror && !this.#pending) {
			this.#done.resolve();
		} else if (!this.#waitingFor) {
			this.#parse(0);
		}
		return this.#done.promise;
	}

	/** Stops parsing, so what isn't parsed yet never will be. */
	abort() {
		this.#aborted = true;
		this.#done.resolve();
	}

	/**
	 * Inserts html right after the script that is running, and parses it right away, up to the next external script.
	 *
	 * @param blockingCopy the external script that the parser waits for, if that's the one that is running
	 */
	write(html: string, blockingCopy?: Element) {
		if (blockingCopy) {
			if (this.#writer !== blockingCopy) {
				// the first call in an external script
				this.#writer = blockingCopy;
				this.#insertionPoint = this.#pending.length;
				if (this.#waitingFor === this.#waitsForWriter) this.#waitingFor = undefined;
			} else if (this.#waitingFor === this.#waitsForWriterEvent) {
				this.#waitingFor = undefined;
			}
		}
		const position = this.#pending.length - this.#insertionPoint;
		this.#pending = this.#pending.slice(0, position) + html + this.#pending.slice(position);
		if (!this.#waitingFor || this.#waitsForMicrotasks) this.#parse(this.#insertionPoint, true);
	}

	/**
	 * Parses the pending html, except for the last characters.
	 *
	 * @param nested whether a script called this, so that its microtasks can't run yet
	 */
	#parse(end: number, nested = false) {
		const { signal, createMirror } = this.#options;
		// the fragment can be destroyed at any time, for example while its response is still streaming
		if (signal.aborted) return;
		const mirror = (this.#mirror ??= createMirror());
		const waitingBefore = this.#waitingFor;
		// a script can write more
		const isLast = !nested && end === 0;
		while (!signal.aborted && !this.#aborted) {
			const element = mirror.advance();
			if (!element) {
				const html = this.#pending.slice(0, this.#pending.length - end);
				if (this.#feed(mirror, html, isLast && this.#ended)) continue;
				break;
			}
			if (!isScript(element)) {
				// it doesn't load if a script has removed the element that it's in
				if (!element.isConnected) continue;
				this.#waitFor(stylesheetSettled(element, { isNew: true }));
				return;
			}

			if (nested) {
				this.#run(element, true);
				// what the script wrote can wait for something already
				if (this.#waitingFor !== waitingBefore) return;
			} else {
				// mutation observers can change or remove the script before it runs
				this.#waitFor(Promise.resolve(), () => this.#run(element, false));
				return;
			}
		}
		if (this.#ended && isLast && !this.#pending && !this.#waitingFor) this.#done.resolve();
	}

	#run(script: ScriptElement, nested: boolean) {
		if (!script.isConnected || !canRun(script)) return;
		if (isEmptyScript(script)) {
			this.#options.onEmptyScript(script);
			return;
		}

		if (nested && isParserBlocking(script)) {
			this.#waitsForWriter = this.#waitFor(this.#options.runWrittenScript(this, script));
			return;
		}

		const insertionPoint = this.#insertionPoint;
		this.#insertionPoint = this.#pending.length;
		const waitingBefore = this.#waitingFor;
		const done = getScriptUrl(script) === null ? this.#options.endOfTask() : undefined;
		const settled = this.#options.runScript(this, script);
		if (settled) {
			// If it ran already, then it could have written something, and its load event is still to come.
			if (!this.#writer) this.#insertionPoint = insertionPoint;
			// The parser could wait for a script that it wrote, which waits for this one.
			if (this.#waitingFor === waitingBefore) {
				this.#waitsForWriter = this.#waitFor(settled);
				if (this.#writer) this.#waitsForWriterEvent = this.#waitsForWriter;
			}
		} else if (getScriptUrl(script) !== null || getScriptKind(script) !== 'classic') {
			this.#insertionPoint = insertionPoint;
		} else if (nested) {
			this.#insertionPoint = insertionPoint;
			void done!.then(() => this.#options.onInlineScriptDone(script));
		} else if (this.#waitingFor === waitingBefore) {
			this.#waitFor(done!, () => this.#options.onInlineScriptDone(script));
			this.#waitsForMicrotasks = true;
		} else {
			void done!.then(() => this.#options.onInlineScriptDone(script));
		}
	}

	#waitFor(promise: Promise<void>, onDone?: () => void): object {
		const token = (this.#waitingFor = {});
		this.#waitsForMicrotasks = false;
		void promise.then(() => {
			// What an external script wrote can wait for something else now.
			const isCurrent = !this.#waitingFor || this.#waitingFor === token;
			if (isCurrent) {
				this.#waitingFor = undefined;
				this.#waitsForMicrotasks = false;
				this.#writer = undefined;
				this.#insertionPoint = 0;
			}
			onDone?.();
			if (isCurrent && !this.#waitingFor) this.#parse(0);
		});
		if (!onDone && this.onWaiting && !this.#reportedAsWaiting) {
			const elements = [...this.#mirror!.waitingElements()];
			if (this.#pending || elements.length) {
				this.#reportedAsWaiting = true;
				this.onWaiting(this.#pending, elements);
			}
		}
		return token;
	}

	#sourceEnded = false;
	/**
	 * Parses the html up to the end of the next script, or a part of it.
	 *
	 * @param atEnd whether nothing follows the html
	 * @returns false if there is nothing to parse until more html arrives
	 */
	#feed(mirror: HtmlMirror, html: string, atEnd: boolean): boolean {
		if (html) {
			const length = mirror.parse(html, atEnd);
			this.#pending = this.#pending.slice(length);
			return length > 0;
		}
		if (!atEnd || this.#sourceEnded) return false;
		this.#sourceEnded = true;
		mirror.end();
		return true;
	}
}

/** Closes the parser of a document while it inserts an iframe, which loads right away. */
function closeWhileParsing(document: Document, write: (html: string) => void, close: () => void) {
	nativeAddEventListener.call(document, 'load', close, { capture: true });
	write('<iframe></iframe>');
	nativeRemoveEventListener.call(document, 'load', close, { capture: true });
}

const CLOSING_SCRIPT_ID = 'wf-closing-script';
let emptyScriptUrl: string | undefined;

// Trying it out in another document takes a few milliseconds. Unlike the user agent string, users can't change this.
const isGecko = CSS.supports('-moz-appearance', 'none');

/** How many times `endOfMicrotasks()` can resolve in one task. */
const LISTENER_COUNT = 32;
/** After that many milliseconds, the browser gets a chance to render and to handle input. */
const MAX_TASK_DURATION = 8;

const taskChannel = new MessageChannel();
const taskCallbacks: (() => void)[] = [];
const microtaskCallbacks: (() => void)[] = [];
let taskStart = 0;
let remainingListeners = 0;

const nativeAddEventListener = EventTarget.prototype.addEventListener;

for (let i = LISTENER_COUNT - 1; i >= 0; i--) {
	nativeAddEventListener.call(taskChannel.port1, 'message', () => {
		remainingListeners = i;
		if (i === LISTENER_COUNT - 1) {
			taskStart = performance.now();
			taskCallbacks.shift()!();
		} else {
			microtaskCallbacks.shift()?.();
		}
	});
}
taskChannel.port1.start();

/**
 * Resolves in the next task, after all microtasks. Unlike a timer, it isn't throttled.
 */
function nextTask(): Promise<void> {
	return new Promise((resolve) => {
		taskCallbacks.push(resolve);
		taskChannel.port2.postMessage(null);
	});
}

/**
 * Resolves after all microtasks, in the same task if possible. The browser can render between two tasks, which takes
 * WebKit 0.1 ms, so that's a lot faster for pages with many scripts.
 *
 * When a browser dispatches an event, it runs all microtasks after each listener. So an event with many listeners has as
 * many of these moments. Our own code runs in such microtasks, and can wait for the next listener.
 */
function endOfMicrotasks(): Promise<void> | undefined {
	const isAvailable =
		remainingListeners > microtaskCallbacks.length && performance.now() - taskStart < MAX_TASK_DURATION;
	return isAvailable ? new Promise((resolve) => microtaskCallbacks.push(resolve)) : undefined;
}

const nativeAppendChild = Node.prototype.appendChild;
const nativeRemove = Element.prototype.remove;
const nativeGetRootNode = Node.prototype.getRootNode;
const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
const nativeFirstElementChild = Object.getOwnPropertyDescriptor(Document.prototype, 'firstElementChild')!.get!;

let uniqueNameCount = 0;

function findGetter(object: object, property: string): (() => EventListener | null) | undefined {
	for (let prototype = object; prototype; prototype = Object.getPrototypeOf(prototype)) {
		const getter = Object.getOwnPropertyDescriptor(prototype, property)?.get;
		if (getter) return getter;
	}
	return undefined;
}

/** Returns a prototype that makes an object behave like the element when its properties are used as variables. */
function forwardTo(element: Element, FragmentObject: ObjectConstructor): object {
	return new Proxy(FragmentObject.create(null), {
		has: (_, property) => property in element,
		get: (_, property) => {
			const value = Reflect.get(element, property, element);
			// Methods must be called on the element, and not on its stand-in. Constructors have a prototype.
			return typeof value === 'function' && !value.prototype ? value.bind(element) : value;
		},
		set: (_, property, value) => Reflect.set(element, property, value, element),
	});
}
