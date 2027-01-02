import { HtmlScanner } from './html-scanner';
import { isScriptBlockingStylesheet } from './stylesheets';
import { markScriptAsHandled } from './script-execution';
import {
	canRun,
	escapeHtml,
	isElement,
	isEmptyScript,
	isHtmlElement,
	isScript,
	markScriptAsStarted,
	nativeAppendChild,
	nativeCreateElement,
	nativeSetAttributeNode,
} from './scripts';

// cspell:ignore shadowrootreferencetarget shadowrootslotassignment

/**
 * Parses html incrementally with the browser's own parser, and copies the parsed nodes into the fragment's DOM up to the
 * next element that the parser would wait for.
 *
 * The html is parsed in a document without a browsing context (the source), where nothing loads or runs. See
 * SCRIPT-EXECUTION.md for why the fragment's html isn't parsed right where it's displayed.
 */
export class HtmlMirror {
	readonly #source: Document;
	readonly #writeSource: (html: string) => void;
	readonly #scanner = new HtmlScanner();
	readonly #fragmentWindow: Window & typeof globalThis;
	readonly #onElement: (element: Element) => void;
	readonly #onRootAttributes: (element: Element) => void;

	/** The node in the fragment's DOM for each source node (for the content of a declarative shadow root, the root). */
	readonly #mirrored = new WeakMap<Node, Node>();
	/** The template element of the content of each template that is mirrored somewhere else, such as in a shadow root. */
	readonly #templates = new WeakMap<Node, Element>();
	/** For source nodes whose parent in the fragment's DOM had children before, the one to insert new nodes in front of. */
	readonly #anchors = new Map<Node, Node | null>();
	/** The open `<template for>` elements, from the outermost to the innermost. */
	readonly #patches: { depth: number; start: ChildNode; end: ChildNode | null }[] = [];
	/** The last source node that is mirrored, except for those that the parser moves in front of a table. */
	#cursor: Node;
	/**
	 * The mirrored elements that the parser could still add to or move, with their parents, from the innermost one: the
	 * ancestors of the cursor, and what is open in front of a table, where the parser puts what isn't allowed in it.
	 */
	readonly #openPath = new Map<Node, Node>();
	/** The text nodes that the parser could still add to, how much of each is mirrored, and the table that it's in front of. */
	readonly #openTexts = new Map<Text, { mirroredLength: number; table: Node | undefined }>();
	/** Nodes that were copied with everything in them, so their descendants aren't in `#mirrored`. */
	readonly #copiedWithDescendants = new WeakSet<Node>();
	/** Whether any element could need more than being copied, judging by the html. */
	#hasSpecialElements = false;
	#hasPictures = false;
	/** The scripts, styles and templates that the parser could be in. They are mirrored once they are complete. */
	#incomplete: Element[] = [];
	/** The script that the html so far ends with. */
	#lastScript: Element | undefined;
	/** That script in the fragment's DOM, while something else has to be mirrored or loaded before it runs. */
	#waitingScript: Element | undefined;
	/** The scripts that their own end tag ended. */
	readonly #closedScripts = new WeakSet<Node>();
	/** The `<noscript>` element that the parser is in. */
	#noscript: Element | undefined;
	#ended = false;

	/** Nodes that aren't inserted yet, by the source node whose children they are. */
	#batches = new Map<Node, DocumentFragment>();

	/**
	 * @param target the node whose children the html describes
	 * @param position where in the target the html is inserted, if a script writes it
	 */
	constructor(
		target: Node,
		{
			fragmentWindow,
			trustedHtml,
			onElement,
			onRootAttributes,
			position,
		}: {
			fragmentWindow: Window & typeof globalThis;
			trustedHtml: (html: string) => string;
			/** Called for each element before it's inserted. */
			onElement: (element: Element) => void;
			/** Called with the html or body element of the source when a tag adds attributes to it. */
			onRootAttributes: (element: Element) => void;
			position?: Position;
		},
	) {
		this.#fragmentWindow = fragmentWindow;
		this.#onElement = onElement;
		this.#onRootAttributes = onRootAttributes;
		// Created by the fragment's realm, so that the fragment's Trusted Types policy applies, and not the host's.
		const source = fragmentWindow.document.implementation.createHTMLDocument('');
		this.#source = source;
		this.#writeSource = (html) => source.write(trustedHtml(html));
		this.#writeSource('<!DOCTYPE html><body>');
		this.#mirrored.set(source.body, target);
		this.#cursor = source.body;

		if (position?.length) this.#startAt(position);
	}

	/** Opens the ancestors of a script in the source too, so that the parser is in the same state as after the script. */
	#startAt(position: Position) {
		const [, ...ancestors] = position.toReversed();
		this.#anchors.set(this.#source.body, position.at(-1)!.next);
		for (const { parent, next } of ancestors) {
			const element = parent as Element;
			const attributes = [...element.attributes].map(({ name, value }) => ` ${name}="${escapeHtml(value)}"`).join('');
			this.#writeSource(`<${element.localName}${attributes}>`);
			const source = this.#cursor.lastChild;
			// the parser doesn't allow this nesting, so continue with the closest ancestor that it does allow
			if ((source as Element | null)?.localName !== element.localName) break;
			this.#mirrored.set(source!, element);
			this.#anchors.set(source!, next);
			this.#cursor = source!;
		}
		this.#rememberOpenPath();
	}

	/**
	 * Parses html up to the end of the first script in it, or a shorter part. Afterwards `advance()` mirrors it.
	 *
	 * @param atEnd whether nothing follows the html
	 * @returns the length of the part, or 0 if more html is needed first
	 */
	parse(html: string, atEnd: boolean): number {
		const part = this.#scanner.next(html, atEnd);
		if (!part) return 0;
		const { type, length, name, endTagLength } = part;
		const text = html.slice(0, length);
		this.#lastScript = undefined;
		if (type === 'script-end-tag') this.#writeScriptEndTag(text);
		else if (type === 'start-tag') this.#writeStartTag(text, name!);
		else if (type === 'noscript-content') this.#writeNoscriptContent(text, length - endTagLength!);
		else this.#write(text);
		this.#incomplete = this.#findIncomplete();
		return length;
	}

	#findIncomplete(): Element[] {
		const names = ['script', 'style', 'template'].filter((name) => this.#scanner.isIn(name));
		if (!names.length) return [];
		let { templateDepth } = this.#scanner;
		return this.#findOpenElements((element) => {
			if (!isAtomic(element) || !names.includes(element.localName)) return false;
			// templates in the innermost open one are complete
			return !isHtmlElement(element, 'template') || templateDepth-- > 0;
		});
	}

	#write(html: string) {
		this.#hasSpecialElements ||= mayHaveSpecialElements(html);
		this.#hasPictures ||= /<picture/i.test(html);
		this.#writeSource(html);
		this.#repeatMoves();
		for (const element of [this.#source.documentElement, this.#source.body]) {
			if (!element.hasAttributes()) continue;
			this.#onRootAttributes(element);
			for (const name of element.getAttributeNames()) element.removeAttribute(name);
		}
	}

	#writeScriptEndTag(tag: string) {
		const [script] = this.#findOpenElements(isScript);
		const textLength = script?.textContent!.length;
		this.#write(tag);
		if (script) {
			const isEnd = isHtmlElement(script, 'script')
				? this.#scanner.endsScript(tag)
				: // an svg script can have the tag in a CDATA section
					script.textContent!.length === textLength;
			if (!isEnd) return;
			this.#closeScript(script);
		}
		this.#scanner.leave();
	}

	#closeScript(script: Element) {
		this.#closedScripts.add(script);
		this.#lastScript = script;
	}

	/** Parses a start tag that the parser could ignore, or that could create an svg or MathML element. */
	#writeStartTag(tag: string, name: string) {
		const find = () => this.#findOpenElements(({ localName }) => localName === name);
		const previous = find();
		this.#write(tag);
		const element = find().find((element) => !previous.includes(element));
		if (!element) return;
		if (isHtmlElement(element, name)) {
			this.#scanner.enter(name);
			if (name === 'noscript') this.#noscript = element;
		} else if (isScript(element)) {
			// an svg script that ends with `/>`
			this.#closeScript(element);
		}
	}

	/**
	 * Parses the content of a `<noscript>`, which is text in a page. In the source, where scripting is disabled, most
	 * browsers would create elements, and the end tag doesn't end the element if one of those is still open.
	 */
	#writeNoscriptContent(html: string, contentLength: number) {
		const text = html.slice(0, contentLength).replace(/\r\n?/g, '\n').replaceAll('\0', '\ufffd');
		if (text) this.#noscript!.append(text);
		this.#write(html.slice(contentLength));
		this.#scanner.leave();
	}

	/** Tells the parser that there is no more html. */
	end() {
		this.#source.close();
		this.#incomplete = [];
		this.#lastScript = undefined;
		this.#ended = true;
	}

	/**
	 * Mirrors the parsed nodes up to and including the next script or stylesheet that the parser waits for.
	 *
	 * @returns that element in the fragment's DOM, or null when all the nodes that were parsed so far are mirrored
	 */
	advance(): Element | null {
		this.#updateText();
		let stop: Element | null = null;
		// The parser could have put something in front of a table that is mirrored already.
		for (const table of this.#openPath.keys()) {
			if (!stop && isHtmlElement(table, 'table')) stop = this.#mirrorNodes(this.#findNew(table.previousSibling), table);
		}
		stop ??= this.#mirrorNodes(this.#next(this.#cursor));
		if (!stop && this.#waitingScript) {
			stop = this.#waitingScript;
			this.#waitingScript = undefined;
		}
		this.#flush();
		if (!stop) this.#endPatches();
		this.#rememberOpenPath();
		return stop;
	}

	/**
	 * Mirrors a node, and those that follow it and aren't mirrored yet.
	 *
	 * @param openTable the table that comes after the nodes, if it's mirrored already
	 */
	#mirrorNodes(first: Node | null, openTable?: Node): Element | null {
		for (let node = first; node; node = this.#next(node)) {
			if (this.#mirrored.has(node)) {
				if (openTable) break;
				// the parser has moved it
				this.#cursor = node;
				continue;
			}
			const table = openTable && node.parentNode === openTable.parentNode ? openTable : undefined;
			const copy = this.#mirror(node, table);
			if (!copy) return null;
			if (canPatch && node.nodeType === Node.PROCESSING_INSTRUCTION_NODE) node = this.#hideMarker(node as ChildNode);
			if (!openTable) this.#cursor = node;
			if (!isElement(copy) || this.#copiedWithDescendants.has(node)) continue;
			this.#onElement(copy);
			if (!isScript(copy)) {
				if (isScriptBlockingStylesheet(copy)) return copy;
			} else if (canRun(copy) && this.#closedScripts.has(node)) {
				// The script can be in front of a table that was parsed before it, so the table must be mirrored first.
				if (node !== this.#lastScript) return copy;
				this.#waitingScript = copy;
			}
		}
		return null;
	}

	/** The parsed elements that aren't mirrored yet. */
	*waitingElements(): Generator<Element> {
		for (let node = this.#next(this.#cursor); node; node = this.#next(node)) if (isElement(node)) yield node;
	}

	/** The next source node in document order, or null. */
	#next(node: Node): Node | null {
		const children = this.#childrenOf(node);
		if (children?.firstChild) return children.firstChild;
		while (node !== this.#source.body) {
			if (node.nextSibling) return node.nextSibling;
			node = this.#parentOf(node);
		}
		return null;
	}

	/** The first node that isn't mirrored, among a node with its previous siblings, and the last descendants of those. */
	#findNew(last: Node | null | undefined): Node | null {
		let first: Node | null = null;
		let node = last;
		for (; node && !this.#mirrored.has(node); node = node.previousSibling) first = node;
		return (node && this.#findNew(this.#childrenOf(node)?.lastChild)) ?? first;
	}

	/** The node whose children are mirrored one by one, or null if the node is mirrored with everything in it. */
	#childrenOf(node: Node): Node | null {
		if (isHtmlElement(node, 'template')) {
			const { content } = node as HTMLTemplateElement;
			return this.#mirrored.has(content) ? content : null;
		}
		return isAtomic(node) || this.#copiedWithDescendants.has(node) ? null : node;
	}

	#parentOf(node: Node): Node {
		const parent = node.parentNode!;
		return this.#templates.get(parent) ?? parent;
	}

	/**
	 * Copies a source node into the fragment's DOM.
	 *
	 * @param table the table that the parser has put the node in front of
	 * @returns the copy, or null if the node must be parsed completely first
	 */
	#mirror(node: Node, table: Node | undefined): Node | null {
		const parent = this.#mirrored.get(node.parentNode!)!;

		if (this.#canCopyWithDescendants(node)) {
			this.#copiedWithDescendants.add(node);
			const copy = this.#importWithDescendants(node);
			this.#mirrored.set(node, copy);
			this.#insert(node.parentNode!, copy, table);
			return copy;
		}

		if (node.nodeType === Node.TEXT_NODE) return this.#insertText(node as Text, (node as Text).data, table);

		if (isHtmlElement(node, 'template')) {
			const template = node as HTMLTemplateElement;
			const target = this.#attachShadow(template, parent) ?? this.#startPatch(template, parent);
			if (target) {
				// there is no copy of the template, and what is in it is mirrored on its own
				const placeholder = document.createDocumentFragment();
				this.#mirrored.set(template, placeholder);
				this.#mirrored.set(template.content, target);
				this.#templates.set(template.content, template);
				if (this.#incomplete.includes(template)) this.#incomplete = this.#findIncomplete();
				return placeholder;
			}
		}

		if (isElement(node) && this.#incomplete.includes(node)) return null;

		const copy = this.#copy(node);
		this.#mirrored.set(node, copy);
		this.#insert(node.parentNode!, copy, table);
		if (isImageOfPicture(node)) loadImage(copy as Element, node);
		// The parser inserts a custom element before it parses the children.
		if (isElement(copy) && this.#getDefinition(copy)) this.#flush();
		return copy;
	}

	/** Copying an element in a single step is much faster, if it's parsed completely and nothing in it is special. */
	#canCopyWithDescendants(node: Node): node is Element {
		return (
			!this.#hasSpecialElements &&
			isElement(node) &&
			node.firstElementChild !== null &&
			this.#isFollowed(node) &&
			!node.matches(SPECIAL_ELEMENTS) &&
			!node.querySelector(SPECIAL_ELEMENTS)
		);
	}

	#importWithDescendants(node: Element): Node {
		const images = this.#hasPictures ? [...node.querySelectorAll('picture > img')] : [];
		if (!images.length) return nativeImportNode.call(document, node, true);
		const copy = importWithoutLoading(node, images);
		copy.querySelectorAll('picture > img').forEach((image, i) => loadImage(image, images[i]));
		return copy;
	}

	/** Whether something follows a node, so that the parser can't add anything to it anymore. */
	#isFollowed(node: Node): boolean {
		const next = node.nextSibling;
		if (!next || this.#ended) return this.#ended;
		// What the parser put in front of an open table can be open too, except for another table.
		return !isHtmlElement(next, 'table') || isHtmlElement(node, 'table') || this.#isFollowed(next);
	}

	#copy(node: Node): Node {
		const definition = isElement(node) && this.#getDefinition(node);
		if (definition) {
			// Its constructor runs before it gets its attributes, and can use what comes before it in the page.
			this.#flush();
			const element = nativeCreateElement.call(this.#fragmentWindow.document, node.localName);
			// The parser sets all attributes before it reports the observed ones.
			const { observedAttributes = [] } = definition as { observedAttributes?: string[] };
			const isObserved = ({ name }: Attr) => +observedAttributes.includes(name);
			const attributes = [...node.attributes].sort((a, b) => isObserved(a) - isObserved(b));
			for (const attribute of attributes) nativeSetAttributeNode.call(element, attribute.cloneNode() as Attr);
			return element;
		}
		if (isElement(node) && node.localName.includes('-') && this.#waitsForRegistry(node)) {
			// An imported element would get the registry of the document.
			const options = { customElementRegistry: null } as ElementCreationOptions;
			const element = document.createElementNS(node.namespaceURI, node.nodeName.toLowerCase(), options);
			for (const attribute of node.attributes) element.setAttributeNode(attribute.cloneNode() as Attr);
			return element;
		}
		if (isImageOfPicture(node)) return importWithoutLoading(node, [node]);
		const copy = nativeImportNode.call(document, node, isAtomic(node));
		if (isHtmlElement(copy, 'template')) this.#attachShadows((copy as HTMLTemplateElement).content);
		if (isScript(copy) && canRun(copy)) {
			markScriptAsStarted(copy);
			markScriptAsHandled(copy);
			// scripts created by the parser aren't async on their own, unless they are empty
			if (!copy.hasAttribute('async') && !isEmptyScript(copy)) (copy as HTMLScriptElement).async = false;
		}
		return copy;
	}

	/** The class of the custom element that the fragment has defined for this element. */
	#getDefinition(element: Element): CustomElementConstructor | undefined {
		const { localName } = element;
		if (!localName.includes('-') || !isHtmlElement(element, localName)) return;
		return this.#fragmentWindow.customElements.get(localName);
	}

	/** Whether an element is in a declarative shadow root that gets its custom element registry from a script. */
	#waitsForRegistry(node: Element): boolean {
		const root = this.#mirrored.get(node.parentNode!)!.getRootNode();
		return (root as { customElementRegistry?: object | null }).customElementRegistry === null;
	}

	/**
	 * Attaches a declarative shadow root, which the parser does only in documents with a browsing context.
	 */
	#attachShadow(template: HTMLTemplateElement, host: Node): Node | undefined {
		const mode = template.getAttribute('shadowrootmode')?.toLowerCase();
		if ((mode !== 'open' && mode !== 'closed') || !isElement(host) || host.shadowRoot) return;
		// a declarative shadow root is inserted together with its host
		try {
			return host.attachShadow({
				mode,
				delegatesFocus: template.hasAttribute('shadowrootdelegatesfocus'),
				clonable: template.hasAttribute('shadowrootclonable'),
				serializable: template.hasAttribute('shadowrootserializable'),
				slotAssignment: /^manual$/i.test(template.getAttribute('shadowrootslotassignment')!) ? 'manual' : 'named',
				referenceTarget: template.getAttribute('shadowrootreferencetarget'),
				...(template.hasAttribute('shadowrootcustomelementregistry') && { customElementRegistry: null }),
			} as ShadowRootInit);
		} catch {
			// not an element that can have a shadow root, or it has one already, so it's a normal template
		}
	}

	/** Attaches the declarative shadow roots in the content of a template that is copied as a whole. */
	#attachShadows(content: DocumentFragment) {
		for (const template of content.querySelectorAll('template')) {
			if (!isHtmlElement(template, 'template')) continue;
			this.#attachShadows(template.content);
			const root = this.#attachShadow(template, template.parentNode!);
			if (!root) continue;
			nativeAppendChild.call(root, template.content);
			template.remove();
		}
	}

	/**
	 * Lets a `<template for="name">` replace what is between `<?start name="name">` and `<?end>`, or `<?marker name="name">`,
	 * if the browser supports that: https://html.spec.whatwg.org/multipage/scripting.html#prepare-content-patching
	 *
	 * The parser would do it in the source, where we couldn't tell what changed. So it doesn't find the markers there, see
	 * `#hideMarker()`.
	 *
	 * @returns the parent of the new content
	 */
	#startPatch(template: HTMLTemplateElement, parent: Node): Node | undefined {
		const name = canPatch && template.getAttribute('for');
		if (!name) return;
		this.#flush();
		// a template in the body can also fill in something in the head
		const { start, end } = findMarkers(isHtmlElement(parent, 'wf-body') ? parent.parentNode! : parent, name);
		if (!start) return;
		const target = start.parentNode!;
		const previous: ChildNode[] = [];
		for (let node = start; node !== end && node.nextSibling && node.nextSibling !== end;) {
			node = node.nextSibling;
			previous.push(node);
		}
		for (const node of previous) node.remove();
		this.#anchors.set(template.content, end);
		this.#patches.push({ depth: this.#scanner.templateDepth, start, end });
		return target;
	}

	#endPatches() {
		const depth = this.#ended ? 0 : this.#scanner.templateDepth;
		while (this.#patches.length && this.#patches.at(-1)!.depth > depth) {
			const { start, end } = this.#patches.pop()!;
			start.remove();
			end?.remove();
		}
	}

	/** Replaces a mirrored marker in the source, so that the parser doesn't find it. */
	#hideMarker(marker: ChildNode): Node {
		const comment = this.#source.createComment('');
		this.#mirrored.set(comment, this.#mirrored.get(marker)!);
		marker.replaceWith(comment);
		return comment;
	}

	/** Inserts a copy at the end of the parent, or in front of the copy of a table. */
	#insert(sourceParent: Node, copy: Node, table: Node | undefined) {
		const parent = this.#mirrored.get(sourceParent)!;
		const tableCopy = this.#getConnectedCopy(table);
		if (tableCopy) {
			this.#flush();
			tableCopy.parentNode!.insertBefore(copy, tableCopy);
			return;
		}
		if (!parent.isConnected || isHtmlElement(parent, 'picture')) {
			parent.insertBefore(copy, this.#getAnchor(sourceParent));
			return;
		}
		let batch = this.#batches.get(sourceParent);
		if (!batch) this.#batches.set(sourceParent, (batch = document.createDocumentFragment()));
		nativeAppendChild.call(batch, copy);
	}

	/** The copy of a table, unless code of the fragment has removed it. */
	#getConnectedCopy(table: Node | undefined): Node | undefined {
		const copy = table && this.#mirrored.get(table);
		return copy?.parentNode ? copy : undefined;
	}

	/** Like the browser's parser, adds text to the text node that is there already, for example because a script added it. */
	#insertText(node: Text, data: string, table: Node | undefined): Text {
		// The parser can have moved the node after it added the text, which `#repeatMoves()` repeats later.
		const sourceParent = this.#openPath.get(node) ?? node.parentNode!;
		const parent = this.#mirrored.get(sourceParent)!;
		const next = this.#getConnectedCopy(table) ?? this.#getAnchor(sourceParent);
		const batch = table ? undefined : this.#batches.get(sourceParent);
		const previous = batch ? batch.lastChild : next ? next.previousSibling : parent.lastChild;
		let text = previous as Text;
		// browsers split a long text into several nodes
		const isSplit = !this.#mirrored.has(node) && node.previousSibling?.nodeType === Node.TEXT_NODE;
		if (previous?.nodeType === Node.TEXT_NODE && !isSplit) {
			text.appendData(data);
		} else {
			text = document.createTextNode(data);
			this.#insert(sourceParent, text, table);
		}
		this.#mirrored.set(node, text);
		return text;
	}

	#flush() {
		for (const [node, batch] of this.#batches) this.#mirrored.get(node)!.insertBefore(batch, this.#getAnchor(node));
		this.#batches.clear();
	}

	/** The node that the children of a source node are inserted in front of, if there is one. */
	#getAnchor(sourceParent: Node): Node | null {
		const anchor = this.#anchors.get(sourceParent);
		return anchor?.parentNode === this.#mirrored.get(sourceParent) ? anchor! : null;
	}

	/** Adds the text that was added to text nodes that are mirrored. */
	#updateText() {
		for (const [node, { mirroredLength, table }] of this.#openTexts) {
			if (node.length === mirroredLength) continue;
			this.#insertText(node, node.data.slice(mirroredLength), table);
			this.#flush();
		}
		this.#openTexts.clear();
	}

	/**
	 * Finds elements that aren't mirrored, among those that can still be open: the last element of the source with its last
	 * descendants, and those in front of a table.
	 */
	#findOpenElements(matches: (element: Element) => boolean): Element[] {
		const elements: Element[] = [];
		const add = (last: Node | null) => {
			if (!last || !isElement(last)) return;
			const parent = isHtmlElement(last, 'template') ? (last as HTMLTemplateElement).content : last;
			const isMirrored = this.#mirrored.has(last);
			// A template that is mirrored is closed, unless its content is mirrored somewhere else.
			if (parent !== last && isMirrored && !this.#mirrored.has(parent)) return;
			if (matches(last) && !isMirrored) elements.push(last);
			add(parent.lastChild);
			add(getOpenPreviousSibling(last));
		};
		add(this.#source.body.lastChild);
		return elements;
	}

	/** Remembers what the parser can still change. */
	#rememberOpenPath() {
		this.#openPath.clear();
		const add = (innermost: Node, table?: Node) => {
			if (innermost.nodeType === Node.TEXT_NODE) {
				const { length, parentNode } = innermost as Text;
				const isInFront = parentNode === table?.parentNode;
				this.#openTexts.set(innermost as Text, { mirroredLength: length, table: isInFront ? table : undefined });
			}
			for (let node = innermost; node !== this.#source.body; node = this.#parentOf(node)) {
				if (this.#openPath.has(node)) return;
				this.#openPath.set(node, node.parentNode!);
				const previous = getOpenPreviousSibling(node);
				if (previous) add(this.#lastMirrored(previous), node);
			}
		};
		add(this.#cursor);
	}

	/** The last descendant of a node that is mirrored on its own, or the node. */
	#lastMirrored(node: Node): Node {
		const last = this.#childrenOf(node)?.lastChild;
		return last && this.#mirrored.has(last) ? this.#lastMirrored(last) : node;
	}

	/**
	 * Repeats how the parser moved open elements for misnested tags such as `<b>1<p>2</b>3`, where it moves the `<p>` out of
	 * the `<b>`, and the 2 into a copy of the `<b>`.
	 */
	#repeatMoves() {
		const nodes = [...this.#openPath].filter(([node, parent]) => node.parentNode !== parent);
		if (!nodes.length) return;
		this.#updateText();
		const moved = new Set<Node>();
		const created = new Set<Node>();

		const insert = (node: Node, copy: Node, parent: Node) => {
			// the parser drops an element if a script has put its new parent into it
			if (copy.contains(parent)) return (copy as ChildNode).remove();
			// in front of the closest sibling that is in its place already
			let next = node.nextSibling;
			while (next && this.#mirrored.get(next)?.parentNode !== parent) next = next.nextSibling;
			parent.insertBefore(copy, next ? this.#mirrored.get(next)! : this.#getAnchor(node.parentNode!));
		};
		const move = (node: Node, previousParent: Node) => {
			const parent = getParent(node);
			if (moved.has(node)) return;
			moved.add(node);
			const copy = this.#mirrored.get(node)!;
			// The parser moves an open element out of its parent from wherever it is. But a new element inside of the parent
			// gets only what is still there, and not what code of the fragment has moved or removed.
			const isMovedOut = !previousParent.contains(node);
			if (isMovedOut || copy.parentNode === this.#mirrored.get(previousParent)) insert(node, copy, parent);
		};
		const getParent = (node: Node): Node => {
			const parent = node.parentNode!;
			if (!this.#mirrored.has(parent)) copyWithChildren(parent);
			return this.#mirrored.get(parent)!;
		};
		const copyWithChildren = (node: Node) => {
			const parent = getParent(node);
			const copy = this.#copy(node);
			this.#mirrored.set(node, copy);
			created.add(node);
			this.#onElement(copy as Element);
			// The parser puts a new element around what was in an ancestor before.
			let previousParent = node.parentNode!;
			let outermost = node;
			while (created.has(previousParent)) {
				outermost = previousParent;
				previousParent = previousParent.parentNode!;
			}
			const wasIn = (child: Node) =>
				this.#mirrored.has(child) &&
				!created.has(child) &&
				(this.#openPath.get(child) ?? previousParent) === previousParent;
			const hasAll = [...node.childNodes].some(wasIn) && ![...previousParent.childNodes].some(wasIn);
			if (hasAll && !this.#anchors.has(previousParent)) {
				// It moved everything, which includes what code of the fragment has added.
				for (const child of [...this.#mirrored.get(previousParent)!.childNodes]) {
					if (child !== this.#mirrored.get(outermost)) nativeAppendChild.call(copy, child);
				}
			}
			for (const child of node.childNodes) {
				if (this.#mirrored.has(child)) move(child, this.#openPath.get(child) ?? previousParent);
			}
			insert(node, copy, parent);
		};
		// from the outermost to the innermost
		for (const [node, parent] of nodes.reverse()) move(node, parent);
		// The parser also creates copies of elements that contain only what is closed already, or nothing.
		for (const node of this.#openPath.keys()) {
			const inFrontOfTable = isHtmlElement(node, 'table');
			for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
				if (this.#mirrored.has(sibling)) continue;
				const hasMirrored = [...sibling.childNodes].some((child) => this.#mirrored.has(child));
				if (hasMirrored || (!inFrontOfTable && isElement(sibling))) copyWithChildren(sibling);
			}
		}
		this.#rememberOpenPath();
	}
}

/** A place inside of a node, as the parent and the next sibling there, and those of all its ancestors in the node. */
export type Position = { parent: Node; next: Node | null }[];

export function getPosition(node: Node, ancestor: Node): Position {
	const position: Position = [];
	for (let child = node; child !== ancestor && child.parentNode; child = child.parentNode) {
		position.push({ parent: child.parentNode, next: child.nextSibling });
	}
	return position;
}

const nativeImportNode = document.importNode;

function isImageOfPicture(node: Node): node is Element {
	return isHtmlElement(node, 'img') && isHtmlElement(node.parentNode!, 'picture');
}

const LOADING_ATTRIBUTES = ['srcset', 'src', 'loading'];

/**
 * Imports an element with images that are in a `<picture>`. WebKit starts to load an image during the import, before it's
 * in there, so it would load the wrong one. So the copies are lazy and have empty urls until `loadImage()`. The attributes
 * aren't just missing, because that would change their order.
 */
function importWithoutLoading(element: Element, images: Element[]): Element {
	const originals = images.map((image) => image.cloneNode() as Element);
	for (const image of images) {
		for (const name of ['srcset', 'src']) if (image.hasAttribute(name)) image.setAttribute(name, '');
		image.setAttribute('loading', 'lazy');
	}
	const copy = nativeImportNode.call(document, element, element !== images[0]) as Element;
	images.forEach((image, i) => loadImage(image, originals[i]));
	return copy;
}

/** Sets the attributes that make an image load. It's lazy until it has all of them. */
function loadImage(image: Element, original: Element) {
	for (const name of LOADING_ATTRIBUTES) {
		const value = original.getAttribute(name);
		if (value === null) image.removeAttribute(name);
		else if (value !== image.getAttribute(name)) image.setAttribute(name, value);
	}
}

/** Elements that load or run something in an order that matters, or that aren't mirrored as they are. */
const SPECIAL_ELEMENTS = 'script,style,link,template,base,meta,wf-html,wf-head,wf-body';

/** Checks for what a selector can't find: event handler attributes, and custom elements that the fragment could define. */
function mayHaveSpecialElements(html: string): boolean {
	return /[\s"'/]on[a-z]+\s*=|<(?!wf-(?:html|head|body)\b)[a-z][^\s>/]*-|<\?/i.test(html);
}

/** Whether the parser replaces markers such as `<?marker name="a">` with the content of `<template for="a">`. */
const canPatch = 'htmlFor' in HTMLTemplateElement.prototype;

/** https://html.spec.whatwg.org/multipage/scripting.html#find-markers */
function findMarkers(scope: Node, name: string): { start: ChildNode | null; end: ChildNode | null } {
	const walker = document.createTreeWalker(scope, NodeFilter.SHOW_PROCESSING_INSTRUCTION);
	while (walker.nextNode()) {
		const start = walker.currentNode as ProcessingInstruction & { getAttribute(name: string): string | null };
		if (start.getAttribute('name') !== name) continue;
		if (start.target === 'marker') return { start, end: start };
		if (start.target !== 'start') continue;
		let nestingLevel = 0;
		for (let node = start.nextSibling; node; node = node.nextSibling) {
			if (node.nodeType !== Node.PROCESSING_INSTRUCTION_NODE) continue;
			const { target } = node as ProcessingInstruction;
			if (target === 'start') nestingLevel++;
			else if (target === 'end' && nestingLevel-- === 0) return { start, end: node };
		}
		return { start, end: null };
	}
	return { start: null, end: null };
}

/**
 * Elements that are mirrored only once they are parsed completely.
 */
function isAtomic(node: Node): boolean {
	return isScript(node) || isHtmlElement(node, 'template') || isHtmlElement(node, 'style');
}

/**
 * Returns what is in front of a table if the parser could have put it there, and still add to it. It closes a table before
 * it inserts another one right after it.
 */
function getOpenPreviousSibling(node: Node): Node | null {
	const { previousSibling } = node;
	if (!previousSibling || !isHtmlElement(node, 'table') || isHtmlElement(previousSibling, 'table')) return null;
	return previousSibling;
}
