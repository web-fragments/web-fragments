import { unpatchedNodeProto } from './main-patches';
import type { ReframedShadowRoot } from './reframed';

type Position = [node: Node, offset: number];

type Selected = {
	/** Where the selection started. */
	anchor: Position;
	/** Where the selection ended. */
	focus: Position;
	/** Whether something outside of the fragment is selected too. */
	isPart: boolean;
};

type SelectMethod = 'collapse' | 'extend' | 'selectAllChildren' | 'setBaseAndExtent' | 'modify';

/** The methods of a document that act on the selection or the focused element. */
const COMMAND_METHODS = [
	'execCommand',
	'queryCommandEnabled',
	'queryCommandIndeterm',
	'queryCommandState',
	'queryCommandSupported',
	'queryCommandValue',
] as const;

/** Only Chromium has this. Read it early, because a script could add its own version that calls `getSelection()`. */
const getRootSelection = (globalThis.ShadowRoot?.prototype as { getSelection?(): Selection | null } | undefined)
	?.getSelection;

/** Commands that change how editing works in the whole document, so it doesn't matter what's selected. */
const SETTINGS = /^(contentReadOnly|defaultParagraphSeparator|enable\w+|insertBrOnReturn|styleWithCSS|useCSS)$/i;

const TEXT_INPUT_TYPE = /^(?:email|number|password|search|tel|text|url)$/;

/** The methods that change a range, or the nodes in it. */
const RANGE_METHODS = [
	'collapse',
	'deleteContents',
	'extractContents',
	'insertNode',
	'selectNode',
	'selectNodeContents',
	'setEnd',
	'setEndAfter',
	'setEndBefore',
	'setStart',
	'setStartAfter',
	'setStartBefore',
	'surroundContents',
] as const;

/**
 * Makes `getSelection()` and `document.execCommand()` work with the fragment's DOM.
 *
 * A document has one selection, which can be in any of its shadow roots, and an iframe has its own. So the native
 * functions give a fragment the selection of its hidden iframe, where nothing can be selected.
 */
export function initializeSelection(
	iframeWindow: Window & typeof globalThis,
	mainDocument: Document,
	root: ReframedShadowRoot,
	adoptRange: (range: Range) => Range,
) {
	const iframeDocument = iframeWindow.document;
	const { selection, isInside, selectOwnPart } = createSelection(iframeWindow, mainDocument, root, adoptRange);
	const getSelection = () => selection;
	replaceMethod(iframeWindow, 'getSelection', (native, target, args) =>
		!target || target === iframeWindow ? getSelection() : native.apply(target, args),
	);

	const documentPrototype = iframeWindow.Document.prototype;
	replaceMethod(documentPrototype, 'getSelection', (native, target, args) =>
		target === iframeDocument ? getSelection() : native.apply(target, args),
	);
	for (const name of COMMAND_METHODS) {
		replaceMethod(documentPrototype, name, (native, target, args) => {
			if (target !== iframeDocument) return native.apply(target, args);

			if (name === 'execCommand' && /^selectAll$/i.test(String(args[0])) && !isEditing()) {
				// would also select the app shell
				if (iframeDocument.body) getSelection().selectAllChildren(iframeDocument.body);
				return !!iframeDocument.body;
			}
			if (SETTINGS.test(String(args[0]))) return native.apply(mainDocument, args);
			// A fragment must not read or change what's selected in the app shell or in another fragment.
			if (!isInFragment()) return native.apply(iframeDocument, args);
			if (name === 'execCommand') selectOwnPart();
			return native.apply(mainDocument, args);
		});
	}

	/** Whether the page's commands act on something in the fragment. */
	function isInFragment() {
		// Firefox keeps the selection in the document when the user clicks into an input
		const element = getFocusedElement(mainDocument);
		if (isTextControl(element)) return isInside(element);
		// WebKit can have a selection without ranges
		if ((mainDocument.getSelection()?.type ?? 'None') !== 'None') return selection.rangeCount > 0;
		// it's null while something outside of the fragment is focused
		return !!iframeDocument.activeElement;
	}

	function isEditing() {
		const { anchorNode } = selection;
		const element = anchorNode?.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode?.parentElement;
		return isTextControl(getFocusedElement(root)) || !!(element as HTMLElement | null | undefined)?.isContentEditable;
	}
}

/** Returns the focused element, also if it's in a shadow root. */
function getFocusedElement(root: DocumentOrShadowRoot): Element | null {
	let element = root.activeElement;
	while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
	return element;
}

function isTextControl(node: Node | null | undefined): boolean {
	const { localName, type } = (node ?? {}) as HTMLInputElement;
	return localName === 'textarea' || (localName === 'input' && TEXT_INPUT_TYPE.test(type));
}

/** Replaces a native method, or the getter of a property. The replacement looks the same, for example its name. */
function replaceMethod(
	owner: object,
	name: string,
	apply: (native: Function, target: unknown, args: unknown[]) => unknown,
) {
	const descriptor = Object.getOwnPropertyDescriptor(owner, name)!;
	const kind = descriptor.get ? 'get' : 'value';
	Object.defineProperty(owner, name, { ...descriptor, [kind]: new Proxy(descriptor[kind], { apply }) });
}

function isSamePosition(a: Position, b: Position): boolean {
	return a[0] === b[0] && a[1] === b[1];
}

function isSameRange(a: AbstractRange, b: AbstractRange): boolean {
	return isSamePosition(getStart(a), getStart(b)) && isSamePosition(getEnd(a), getEnd(b));
}

function getStart(range: AbstractRange): Position {
	return [range.startContainer, range.startOffset];
}

function getEnd(range: AbstractRange): Position {
	return [range.endContainer, range.endOffset];
}

function getRanges(selection: Selection): Range[] {
	return Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index));
}

function createRange({ anchor, focus }: Pick<Selected, 'anchor' | 'focus'>): Range {
	const range = new Range();
	range.setStart(...anchor);
	range.setEnd(...focus);
	// if the focus is before the anchor, setEnd() has moved the start too
	if (!isSamePosition(getStart(range), anchor)) range.setEnd(...anchor);
	return range;
}

/** Returns the text that the user can see in a range, with each block on its own line, like `Selection.toString()`. */
function* getTexts(range: Range): Generator<string> {
	const root = range.commonAncestorContainer;
	const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let lastBlock: Element | null | undefined;
	for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
		if (node.nodeType !== Node.TEXT_NODE || !range.intersectsNode(node)) continue;
		const textRange = new Range();
		textRange.selectNodeContents(node);
		if (node === range.startContainer) textRange.setStart(node, range.startOffset);
		if (node === range.endContainer) textRange.setEnd(node, range.endOffset);
		// scripts, styles and hidden elements don't have any
		if (textRange.collapsed || !textRange.getClientRects().length) continue;

		let block = node.parentElement;
		while (block && /^(?:inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
		if (lastBlock !== undefined && block !== lastBlock) yield '\n';
		lastBlock = block;
		const isPreformatted = /pre|break-spaces/.test(getComputedStyle(node.parentElement ?? block!).whiteSpace);
		yield isPreformatted ? textRange.toString() : textRange.toString().replace(/\s+/g, ' ');
	}
}

function hasText(range: Range): boolean {
	for (const text of getTexts(range)) if (text.trim()) return true;
	return false;
}

/** Returns the element that has the node in its shadow root. */
function getHost(node: Node): Element | null {
	const root = unpatchedNodeProto.getRootNode.call(node);
	// document.host can be an element too, for example a form with that name
	return root.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? (root as ShadowRoot).host : null;
}

/** Returns the ranges with their positions in these shadow roots. Browsers don't tell them for any other ones. */
function getComposedRanges(selection: Selection, shadowRoots: ShadowRoot[]): StaticRange[] {
	if (!selection.getComposedRanges) return [];
	try {
		return selection.getComposedRanges({ shadowRoots });
	} catch {
		// Safari before version 26
		return selection.getComposedRanges(...(shadowRoots as unknown[] as []));
	}
}

/**
 * Creates the selection that a fragment sees. It's the part of the page's selection that is in the fragment. While
 * something else is selected, it's empty and leaves the page's selection alone, as if the fragment was in an iframe.
 *
 * See https://w3c.github.io/selection-api/#selection-interface
 */
function createSelection(
	iframeWindow: Window & typeof globalThis,
	mainDocument: Document,
	root: ReframedShadowRoot,
	/** Makes the scripts that are inserted through a range of the host realm run in the fragment. */
	adoptRange: (range: Range) => Range,
) {
	const { Selection, DOMException } = iframeWindow;
	const { contains } = iframeWindow.Node.prototype;
	const { cloneRange } = iframeWindow.Range.prototype;
	// the fragment's scripts may replace the methods
	const { collapse, extend, selectAllChildren, setBaseAndExtent, modify } = Selection.prototype;
	const nativeMethods = { collapse, extend, selectAllChildren, setBaseAndExtent, modify };
	const wfDocument = root.querySelector('wf-document')!;
	/** The range that the fragment selected, or got from `getRangeAt()`. */
	let ownRange: Range | undefined;

	// Don't keep it. Firefox creates another one after the page was hidden, and returns null until then.
	const getPageSelection = () => mainDocument.getSelection();

	function getSelected(): Selected | undefined {
		const pageSelection = getPageSelection();
		// WebKit can have a selection without ranges
		if (!pageSelection || pageSelection.type === 'None') return;
		const ranges = getComposedRanges(pageSelection, [root]);
		const [range] = ranges;
		// in Firefox, the user can select several ranges, also in different fragments
		if (pageSelection.rangeCount > 1 && ![...ranges, ...getRanges(pageSelection)].every(isRangeInside)) return;

		// Firefox doesn't hide nodes in shadow roots, and Chromium doesn't if a script selected them. For what the user
		// selected, Chromium has a separate selection in each shadow root. Other browsers don't have that.
		// None of these tells if the user also selected something outside of the fragment.
		const selections = range && !isRangeInside(range) ? [] : [pageSelection, getRootSelection?.call(root)];
		for (const selection of selections) {
			const { anchorNode, anchorOffset = 0, focusNode, focusOffset = 0 } = selection ?? {};
			if (!isInside(anchorNode) || !isInside(focusNode) || isWrapper(anchorNode) || isWrapper(focusNode)) continue;
			// in Chromium before version 137, this can mean that the user selected more
			if (!range && (anchorNode === wfDocument || focusNode === wfDocument)) continue;
			return { anchor: [anchorNode, anchorOffset], focus: [focusNode, focusOffset], isPart: false };
		}

		// The user can also select more than the fragment. For example, a triple click on its last paragraph also selects
		// the line break after it, up to the next text in the app shell.
		if (!range || !(isInside(range.startContainer) || isInside(range.endContainer))) return;
		const isPart = !isRangeInside(range);
		let start = limitPosition(getStart(range), 'start');
		let end = limitPosition(getEnd(range), 'end');
		if (isInnerSelection(pageSelection, start, end)) end = start;
		if (isPart && !hasText(createRange({ anchor: start, focus: end }))) return;
		return isBackward(pageSelection) ? { anchor: end, focus: start, isPart } : { anchor: start, focus: end, isPart };
	}

	/** Reduces the page's selection to the part that is in the fragment. */
	function selectOwnPart() {
		const selected = getSelected();
		if (selected?.isPart) select('setBaseAndExtent', ...selected.anchor, ...selected.focus);
	}

	/** Throws the native error if it isn't a range. */
	function assertRange(range: Range) {
		cloneRange.call(range);
	}

	function getSelectedOrThrow(): Selected {
		const selected = getSelected();
		if (!selected) throw new DOMException('There is no selection.', 'InvalidStateError');
		return selected;
	}

	/** Whether a node is in the fragment's document, also in a shadow root of one of its elements. */
	function isInside(node: Node | null | undefined): node is Node {
		while (node && !contains.call(root, node)) node = getHost(node);
		return !!node;
	}

	/** Whether it's something around `<wf-html>`, which the fragment's scripts don't know about. */
	function isWrapper(node: Node): boolean {
		const { documentElement } = iframeWindow.document;
		return node === root || (node === wfDocument && documentElement?.localName === 'wf-html');
	}

	function isRangeInside(range: AbstractRange): boolean {
		return isInside(range.startContainer) && isInside(range.endContainer);
	}

	/** Returns the closest position in the fragment. */
	function limitPosition([node, offset]: Position, edge: 'start' | 'end'): Position {
		if (!isInside(node) || isWrapper(node)) {
			const { body } = iframeWindow.document;
			const child = edge === 'start' ? wfDocument.firstChild : wfDocument.lastChild;
			node = body?.localName === 'wf-body' ? body : (child ?? wfDocument);
			offset = edge === 'start' ? 0 : Infinity;
		}
		// WebKit can return an offset from before the node got shorter
		return [node, Math.min(offset, (node as CharacterData).data?.length ?? node.childNodes.length)];
	}

	/**
	 * Whether the selection is in the shadow root of an element, such as an input. Browsers return a range around the
	 * element then. In a normal page, it's a caret in front of the element.
	 */
	function isInnerSelection(pageSelection: Selection, start: Position, end: Position): boolean {
		if (start[0] !== end[0] || start[1] + 1 !== end[1]) return false;
		if (pageSelection.type === 'Caret') return true;
		const element = start[0].childNodes[start[1]] as Element | undefined;
		if (isTextControl(element)) return element!.matches(':focus');
		const shadowRoot = element?.shadowRoot;
		return !!shadowRoot && !root.contains(getComposedRanges(pageSelection, [root, shadowRoot])[0].startContainer);
	}

	function isBackward({ direction, anchorNode, anchorOffset, focusNode, focusOffset }: Selection): boolean {
		if (direction && direction !== 'none') return direction === 'backward';
		if (!anchorNode || !focusNode) return false;
		const range = createRange({ anchor: [anchorNode, anchorOffset], focus: [focusNode, focusOffset] });
		return !range.collapsed && !isSamePosition(getStart(range), [anchorNode, anchorOffset]);
	}

	/** Changes the page's selection, with the function of the fragment's realm, so that its errors are from there too. */
	function select<K extends SelectMethod>(method: K, ...args: Parameters<Selection[K]>) {
		const pageSelection = getPageSelection();
		if (pageSelection) (nativeMethods[method] as Function).apply(pageSelection, args);
		ownRange = undefined;
	}

	/** The range of a selection is live: if a script changes the range, the selection changes too. */
	function makeLive(range: Range): Range {
		if (Object.hasOwn(range, 'setStart')) return range;
		for (const name of RANGE_METHODS) {
			const value = new Proxy<Function>(range[name], {
				apply(native, target, args) {
					const selected = target === ownRange && isSelected(target) ? getSelected() : undefined;
					const isForward = selected && isSamePosition(selected.anchor, getStart(target));
					const result = native.apply(target, args);
					if (selected && isRangeInside(target) && !isSelected(target)) {
						const [anchor, focus] = isForward ? [getStart, getEnd] : [getEnd, getStart];
						select('setBaseAndExtent', ...anchor(target), ...focus(target));
						ownRange = target;
					}
					return result;
				},
			});
			Object.defineProperty(range, name, { value, configurable: true, writable: true });
		}
		return range;
	}

	function isSelected(range: Range): boolean {
		const selected = getSelected();
		return !!selected && isSameRange(range, createRange(selected));
	}

	class FragmentSelection {
		get anchorNode() {
			return getSelected()?.anchor[0] ?? null;
		}

		get anchorOffset() {
			return getSelected()?.anchor[1] ?? 0;
		}

		get focusNode() {
			return getSelected()?.focus[0] ?? null;
		}

		get focusOffset() {
			return getSelected()?.focus[1] ?? 0;
		}

		// Chromium and WebKit still have these older names
		get baseNode() {
			return this.anchorNode;
		}

		get baseOffset() {
			return this.anchorOffset;
		}

		get extentNode() {
			return this.focusNode;
		}

		get extentOffset() {
			return this.focusOffset;
		}

		get isCollapsed() {
			const selected = getSelected();
			return !selected || isSamePosition(selected.anchor, selected.focus);
		}

		get rangeCount() {
			return getSelected() ? Math.max(1, getPageSelection()!.rangeCount) : 0;
		}

		get type() {
			const selected = getSelected();
			if (!selected) return 'None';
			return selected.isPart ? 'Range' : getPageSelection()!.type;
		}

		get direction() {
			return getSelected() ? getPageSelection()!.direction : 'none';
		}

		getRangeAt(index: number): Range {
			index >>>= 0;
			if (index >= this.rangeCount) throw new DOMException(`${index} is not a valid index.`, 'IndexSizeError');

			const pageSelection = getPageSelection()!;
			if (pageSelection.rangeCount > 1) return adoptRange(pageSelection.getRangeAt(index));
			const pageRange = pageSelection.rangeCount ? pageSelection.getRangeAt(0) : undefined;
			const range = createRange(getSelectedOrThrow());
			if (!ownRange || !isSameRange(ownRange, range)) {
				ownRange = pageRange && isSameRange(pageRange, range) ? adoptRange(pageRange) : makeLive(adoptRange(range));
			}
			return ownRange;
		}

		addRange(range: Range) {
			assertRange(range);
			// there can only be one range
			if (this.rangeCount || !isRangeInside(range)) return;
			const pageSelection = getPageSelection();
			pageSelection?.removeAllRanges();
			pageSelection?.addRange(range);
			if (pageSelection && !this.rangeCount) {
				// WebKit ignores ranges in a shadow root
				select('setBaseAndExtent', ...getStart(range), ...getEnd(range));
				makeLive(range);
			}
			ownRange = range;
		}

		removeRange(range: Range) {
			assertRange(range);
			if (!this.rangeCount || range !== this.getRangeAt(0)) {
				throw new DOMException('The range is not selected.', 'NotFoundError');
			}
			this.removeAllRanges();
		}

		removeAllRanges() {
			if (getSelected()) getPageSelection()!.removeAllRanges();
		}

		empty() {
			this.removeAllRanges();
		}

		collapse(node: Node | null | undefined, offset = 0) {
			if (node === null || node === undefined) this.removeAllRanges();
			else if (isInside(node)) select('collapse', node, offset);
			// throws an error if the offset is wrong
			else new iframeWindow.Range().setStart(node, offset);
		}

		setPosition(node: Node | null | undefined, offset = 0) {
			this.collapse(node, offset);
		}

		collapseToStart() {
			select('collapse', ...getStart(createRange(getSelectedOrThrow())));
		}

		collapseToEnd() {
			select('collapse', ...getEnd(createRange(getSelectedOrThrow())));
		}

		extend(node: Node, offset = 0) {
			if (!isInside(node)) return;
			const { anchor, focus, isPart } = getSelectedOrThrow();
			// WebKit loses the direction in extend(). But it doesn't tell where the user started either, so only it knows.
			const isAnchorKnown = isPart || isSamePosition(anchor, focus) || getPageSelection()!.direction !== 'none';
			if (isAnchorKnown) select('setBaseAndExtent', ...anchor, node, offset);
			else select('extend', node, offset);
		}

		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			if (isInside(anchorNode) && isInside(focusNode)) {
				select('setBaseAndExtent', anchorNode, anchorOffset, focusNode, focusOffset);
			} else {
				new iframeWindow.Range().setStart(anchorNode, anchorOffset);
				new iframeWindow.Range().setStart(focusNode, focusOffset);
			}
		}

		selectAllChildren(node: Node) {
			if (isInside(node)) select('selectAllChildren', node);
			// throws an error for a doctype
			else new iframeWindow.Range().selectNodeContents(node);
		}

		modify(alter?: string, direction?: string, granularity?: string) {
			if (!getSelected()) return;
			selectOwnPart();
			select('modify', alter, direction, granularity);
		}

		deleteFromDocument() {
			for (let index = 0; index < this.rangeCount; index++) this.getRangeAt(index).deleteContents();
		}

		containsNode(node: Node, allowPartialContainment = false): boolean {
			if (!getSelected()) return false;
			const pageSelection = getPageSelection()!;
			if (pageSelection.containsNode(node, allowPartialContainment)) return true;
			if (isInside(pageSelection.anchorNode)) return false;
			// WebKit doesn't find nodes in a shadow root
			const range = this.getRangeAt(0);
			if (allowPartialContainment || !range.intersectsNode(node)) return range.intersectsNode(node);
			const contents = new Range();
			contents.selectNodeContents(node);
			return (
				range.compareBoundaryPoints(Range.START_TO_START, contents) <= 0 &&
				range.compareBoundaryPoints(Range.END_TO_END, contents) >= 0
			);
		}

		getComposedRanges(...args: (GetComposedRangesOptions | ShadowRoot | undefined)[]): StaticRange[] {
			// WebKit also accepts the shadow roots as separate arguments
			const shadowRoots = args.flatMap((arg) => (arg && 'host' in arg ? arg : (arg?.shadowRoots ?? [])));
			const selected = getSelected();
			if (!selected) return [];
			if (selected.isPart) return [new StaticRange(createRange(selected))];
			return getComposedRanges(getPageSelection()!, [root, ...shadowRoots]);
		}

		toString(): string {
			const selected = getSelected();
			if (!selected) return '';
			// in Firefox, this is the selected text of the focused input
			const focused = getFocusedElement(mainDocument);
			const isElsewhere = isTextControl(focused) && !isInside(focused);
			if (selected.isPart || isElsewhere) return [...getTexts(createRange(selected))].join('');
			return getPageSelection()!.toString();
		}
	}

	const { prototype } = Selection;
	const selection: Selection = Object.create(prototype);
	const ours: Record<string, PropertyDescriptor> = Object.getOwnPropertyDescriptors(FragmentSelection.prototype);
	for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
		if (name === 'constructor' || !(descriptor.get || typeof descriptor.value === 'function')) continue;
		const method = Object.hasOwn(ours, name) ? (ours[name].get ?? ours[name].value) : undefined;
		const needsObject = /^(?:addRange|containsNode|extend|removeRange|selectAllChildren)$/.test(name);

		replaceMethod(prototype, name, (native, target, args) => {
			if (target !== selection) return native.apply(target, args);
			// The native method throws the right error for a wrong argument.
			const isValid = args.length >= native.length && (!needsObject || (args[0] && typeof args[0] === 'object'));
			return isValid && method ? method.apply(target, args) : native.apply(getPageSelection(), args);
		});
	}
	return { selection, isInside, selectOwnPart };
}
