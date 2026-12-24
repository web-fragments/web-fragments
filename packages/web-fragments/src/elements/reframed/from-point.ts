import type { ReframedShadowRoot } from './reframed';

/**
 * Makes `document.elementFromPoint()` and similar functions find the elements and the text of the fragment.
 *
 * The native functions look in the hidden iframe, which has no layout. The positions are the same as those of mouse
 * events and `getBoundingClientRect()`. As in an iframe, a fragment only gets its own elements, also if an element of
 * the app shell is on top of them.
 */
export function initializeFromPoint(
	iframeWindow: Window & typeof globalThis,
	mainDocument: Document,
	root: ReframedShadowRoot,
) {
	const { Document, Range, ShadowRoot, document } = iframeWindow;
	// from the fragment's realm, so that their errors and arrays are from there too
	const { elementFromPoint, elementsFromPoint } = ShadowRoot.prototype;
	const { caretPositionFromPoint } = Document.prototype;

	const isInFragment = (node: Node | null): node is Node =>
		!!node && node !== root && root.contains(node) && (node as Element).localName !== 'wf-document';

	// these don't call each other through `document`, because scripts may replace them there
	const getElements = (args: [x: number, y: number]) => elementsFromPoint.apply(root, args).filter(isInFragment);

	defineMethods({
		elementFromPoint(...args) {
			const element = elementFromPoint.apply(root, args);
			// something of the app shell can be on top of the fragment
			return isInFragment(element) ? element : (getElements(args)[0] ?? null);
		},

		elementsFromPoint(...args) {
			return getElements(args);
		},
	});

	// Chrome before version 128 and Safari before version 26.2 don't have it, and can't find text in a shadow root
	if (!caretPositionFromPoint) return;

	const getCaretPosition = (x: number, y: number, options?: CaretPositionFromPointOptions) => {
		const shadowRoots = options?.shadowRoots ?? [];
		const position = caretPositionFromPoint.call(mainDocument, x, y, { shadowRoots: [root, ...shadowRoots] });
		const node = position && position.offsetNode;
		if (!isInFragment(node) && !shadowRoots.some((root) => root.contains(node))) return null;
		// for a point next to the fragment, browsers return the closest text
		return getElements([x, y]).length ? position : null;
	};

	defineMethods({
		caretPositionFromPoint(x, y, options) {
			return getCaretPosition(x, y, options);
		},

		// The older version of caretPositionFromPoint(). Its arguments are integers, and 0 if they are missing.
		caretRangeFromPoint(x, y) {
			const position = getCaretPosition(x | 0, y | 0);
			if (!position) return null;
			const { offsetNode, offset } = position;
			const range = new Range();
			// in a text field, the offset is the one in its value
			const isTextField = /^(?:input|textarea)$/.test((offsetNode as Element).localName);
			const length = (offsetNode as Text).data?.length ?? offsetNode.childNodes.length;
			if (isTextField || offset > length) range.setStartBefore(offsetNode);
			else range.setStart(offsetNode, offset);
			range.collapse(true);
			return range;
		},
	});

	function defineMethods(methods: Partial<Document>) {
		for (const [name, value] of Object.entries(methods)) {
			Object.defineProperty(document, name, { value, configurable: true, writable: true });
		}
	}
}
