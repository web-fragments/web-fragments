import { hasEventHandlerAttribute } from './event-handler-attributes';
import { isHeldBackNestedIframe } from './held-back-nested-iframes';
import { getScriptUrl } from './scripts';
import type { ScriptElement } from './scripts';

/**
 * The element that the gateway adds behind the html of a pierced fragment, see middleware/web.ts. Nothing else tells us
 * that the html is complete before the app shell's is too, which can take long if the app shell streams its own html.
 */
const END_SELECTOR = 'wf-end';

/** How often to check whether the end tag of a script has arrived, in milliseconds. */
const END_TAG_INTERVAL = 20;

/**
 * The html of a pierced fragment, which the browser's parser adds to the fragment's DOM.
 *
 * It's usually complete when the fragment starts. But the app shell can start Web Fragments while the page is still
 * loading, for example from an async script. Then the html goes on arriving, also after the app shell has moved the
 * fragment into its `<web-fragment>`: a parser adds elements to the one that it's in, wherever that is.
 */
export class PiercedHtml {
	readonly #root: ShadowRoot;
	readonly #onElements: (elements: Element[]) => void;
	readonly #signal: AbortSignal;
	readonly #observer = new MutationObserver((records) => this.#onRecords(records));
	readonly #seen = new WeakSet<Element>();
	readonly #templates: HTMLTemplateElement[] = [];
	#change = Promise.withResolvers<void>();
	#isComplete = false;

	/**
	 * @param onElements called whenever html has arrived, with the scripts, links, held back iframes and special elements
	 * in it, if any. A script can still be incomplete, see `isScriptComplete()`.
	 */
	constructor(root: ShadowRoot, onElements: (elements: Element[]) => void, signal: AbortSignal) {
		this.#root = root;
		this.#onElements = onElements;
		this.#signal = signal;
	}

	/** Passes on the elements that have arrived already, and waits for the others if the html isn't complete. */
	start() {
		this.#isComplete = this.#signal.aborted || this.#hasEnded();
		if (!this.#isComplete) {
			this.#observe(this.#root);
			document.addEventListener('readystatechange', this.#update);
			this.#signal.addEventListener('abort', this.#stop);
		}
		this.#onElements(this.#findElements(this.#root));
	}

	/** Whether all of the html has arrived, or the fragment was destroyed. */
	get isComplete(): boolean {
		return this.#isComplete;
	}

	/** Resolves once more elements have arrived, or the html is complete. */
	async change(): Promise<void> {
		if (!this.#isComplete) await this.#change.promise;
	}

	/**
	 * Whether the end tag of a script has arrived. Until then, the script must stay inert and where it is.
	 *
	 * When the parser gets to the end tag, it makes the script "force async", because it doesn't run scripts of this type:
	 * https://html.spec.whatwg.org/multipage/scripting.html#prepare-the-script-element. The `async` property shows that,
	 * unless there is an attribute of that name too, which the gateway therefore renames.
	 */
	isScriptComplete(script: ScriptElement): boolean {
		return (
			this.#isComplete ||
			getScriptUrl(script) !== null ||
			((script as HTMLScriptElement).async && !script.hasAttribute('async')) ||
			script.nextSibling !== null
		);
	}

	/** Resolves once the end tag of a script has arrived. Nothing tells us about it. */
	async scriptCompleted(script: ScriptElement): Promise<void> {
		// Browsers run microtasks right before they handle the end tag, so usually it's there in the next task.
		for (let delay = 0; !this.isScriptComplete(script); delay = END_TAG_INTERVAL) {
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}

	/**
	 * Undoes what the gateway did to the scripts in templates, so that they run when the fragment uses a template. Must be
	 * called before a script runs, because the content of a template that arrived earlier could have been incomplete.
	 */
	restoreTemplates() {
		this.#templates.forEach(restoreTemplate);
		if (this.#isComplete) this.#templates.length = 0;
	}

	#observe(root: ShadowRoot) {
		this.#observer.observe(root, { childList: true, subtree: true });
	}

	#onRecords(records: MutationRecord[]) {
		const elements: Element[] = [];
		for (const { addedNodes } of records) {
			for (const node of addedNodes) {
				if (node.nodeType !== Node.ELEMENT_NODE || !node.isConnected || this.#seen.has(node as Element)) continue;
				elements.push(...this.#findElements(node));
			}
		}
		this.#addElements(elements);
		this.#update();
	}

	/** Passes on the elements that arrived after the fragment has started. */
	#addElements(elements: Element[]) {
		// The fragment's own code inserts elements too. Its scripts aren't inert, and have been taken care of already.
		const added = elements.filter(
			(element) => element.localName !== 'script' || element.getAttribute('type') === 'inert',
		);
		this.#onElements(added);
		if (added.length) this.#notify();
	}

	readonly #update = () => {
		if (!this.#hasEnded()) return;
		// The observer doesn't know the shadow roots that were attached after their hosts have arrived.
		this.#addElements(this.#findElements(this.#root));
		this.#stop();
	};

	#hasEnded(): boolean {
		// If the fragment's html leaves elements open, then the parser puts the end into one of them.
		const end = this.#root.querySelector(END_SELECTOR);
		end?.remove();
		// The end can be missing, for example if the html stops in the middle of a comment, or if the gateway is older.
		return end !== null || document.readyState !== 'loading';
	}

	readonly #stop = () => {
		this.#isComplete = true;
		this.#observer.disconnect();
		document.removeEventListener('readystatechange', this.#update);
		this.#signal.removeEventListener('abort', this.#stop);
		this.#notify();
	};

	#notify() {
		this.#change.resolve();
		this.#change = Promise.withResolvers();
	}

	/** Finds the elements that weren't found before, including those in declarative shadow roots. */
	#findElements(root: Node): Element[] {
		const elements: Element[] = [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
		let node: Node | null = root.nodeType === Node.ELEMENT_NODE ? root : walker.nextNode();
		for (; node; node = walker.nextNode()) {
			const element = node as Element;
			const { localName, shadowRoot } = element;
			if (!this.#seen.has(element)) {
				this.#seen.add(element);
				if (
					/^(script|link|style|base|meta|wf-html|wf-head|wf-body)$/.test(localName) ||
					isHeldBackNestedIframe(element) ||
					hasEventHandlerAttribute(element)
				) {
					elements.push(element);
				}
				if (localName === 'template') this.#templates.push(element as HTMLTemplateElement);
			}
			if (shadowRoot) {
				if (!this.#isComplete) this.#observe(shadowRoot);
				elements.push(...this.#findElements(shadowRoot));
			}
		}
		return elements;
	}
}

function restoreTemplate({ content }: HTMLTemplateElement) {
	if (!content) return;
	content.querySelectorAll('script').forEach(restoreScriptType);
	content.querySelectorAll<HTMLLinkElement>('link[rel*=inert-]').forEach(restoreLinkRel);
	content.querySelectorAll('template').forEach(restoreTemplate);
}

/**
 * Restore the original script type and erase any signs of us making the script inert.
 */
export function restoreScriptType(script: Element) {
	if (script.getAttribute('type') !== 'inert') return;
	const scriptType = script.getAttribute('data-script-type');
	script.removeAttribute('data-script-type');
	if (scriptType !== null) script.setAttribute('type', scriptType);
	else script.removeAttribute('type');
	const async = script.getAttribute('data-script-async');
	script.removeAttribute('data-script-async');
	if (async !== null) script.setAttribute('async', async);
}

/**
 * Reverses the `setInertLinkRel` operation.
 */
export function restoreLinkRel(link: HTMLLinkElement) {
	const rel = link.getAttribute('rel');
	if (rel?.includes('inert-')) link.setAttribute('rel', rel.replace(/(^|\s)inert-/g, '$1'));
}
