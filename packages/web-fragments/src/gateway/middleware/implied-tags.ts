import { HtmlScanner, type HtmlToken } from './html-scanner';

const DOCUMENT_TAG = /^(?:html|head|body|frameset)$/;
/** Elements that belong in the head. Everything else starts the body, unless the head has a start tag. */
const HEAD_ELEMENT = /^(?:base|basefont|bgsound|link|meta|noframes|noscript|script|style|template|title)$/;

/** As the scanner sees it, with one character for each byte. */
const BYTE_ORDER_MARK = '\u00EF\u00BB\u00BF';

/** The tags before the body, in their order. A step is the number of these tags that a document has so far. */
const TAGS = ['<html>', '<head>', '</head>'];
const [BEFORE_HTML, BEFORE_HEAD, IN_HEAD, AFTER_HEAD] = [0, 1, 2, 3];

/**
 * Adds the `<html>`, `<head>`, `</head>` and `<body>` tags that a document leaves out.
 *
 * They're optional in html, and browsers add the elements themselves. But they can't do that for a fragment, because
 * it's a part of another document, and its elements have other names there.
 *
 * It only changes the start of a document, up to its body. Everything else passes through unchanged, as soon as it
 * arrives. That includes html that isn't a document, which is html that starts with something else than a doctype,
 * `<html>`, `<head>` or `<body>`.
 *
 * Some documents have a tag in the wrong place, for example a `<script>` before `<html lang="en">`. Browsers create the
 * element early, and add the attributes when they get to the tag. That's impossible here, so the tag isn't added early
 * if the real one has arrived already. If it arrives later, the fragment has both elements.
 *
 * See https://html.spec.whatwg.org/multipage/parsing.html#the-before-html-insertion-mode and the sections after it.
 *
 * @param options.removeDoctype - Leaves out the doctype and the byte order mark, for html that isn't at the start of a
 *   page. Some browsers might not like a nested doctype, for example Firefox in some cases.
 */
export function addImpliedTags(response: Response, { removeDoctype = false } = {}): Response {
	if (!response.body) return response;

	const encoder = new TextEncoder();
	// Turns each byte into one character, so that a position is the same in the text and in the bytes. That's enough to
	// find tags, because these are always ASCII.
	const decoder = new TextDecoder('latin1');

	const scanner = new HtmlScanner();
	let step = BEFORE_HTML;
	let isDocument = false;
	let isInDoctype = false;
	let isStart = true;
	let isHeadExplicit = false;
	let templateDepth = 0;
	let isDone = false;
	let unread: Uint8Array = new Uint8Array();

	function transform(bytes: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
		const html = decoder.decode(bytes);
		let written = 0;
		/** The next one of the document's own tags that has arrived. It's null if there's none. */
		let nextTag: HtmlToken | null | undefined;

		if (isInDoctype) skipDoctype(0);
		if (isStart && html.startsWith(BYTE_ORDER_MARK) && removeDoctype) written = BYTE_ORDER_MARK.length;
		scanner.position = 0;
		for (let token; !isDone && (token = scanner.next(html));) handleToken(token);

		const end = isDone ? bytes.length : scanner.position;
		if (end > written) controller.enqueue(bytes.subarray(written, end));
		unread = bytes.subarray(end);
		isStart &&= end === 0;

		function skipDoctype(start: number) {
			if (start > written) controller.enqueue(bytes.subarray(written, start));
			const end = html.indexOf('>', start);
			isInDoctype = end === -1;
			written = isInDoctype ? bytes.length : end + 1;
		}

		function handleToken(token: HtmlToken) {
			const { type, name } = token;
			if (type === 'doctype') {
				isDocument = true;
				if (removeDoctype) skipDoctype(token.start);
			} else if (type === 'start tag' && DOCUMENT_TAG.test(name) && templateDepth === 0) {
				isDocument = true;
				handleDocumentTag(token);
			} else if (!isDocument) {
				isDone = true;
			} else if (name === 'template') {
				if (type === 'start tag' && templateDepth === 0) handleHeadElement(token);
				templateDepth = Math.max(0, templateDepth + (type === 'start tag' ? 1 : -1));
			} else if (templateDepth > 0) {
				// anything can be in there
			} else if (type === 'end tag') {
				if (name === 'head') {
					addTags(token, IN_HEAD);
					step = AFTER_HEAD;
				} else if ((name === 'body' || name === 'html') && !findNextTag(token)) {
					addTags(token, AFTER_HEAD, '<body>');
				}
			} else if (HEAD_ELEMENT.test(name)) {
				handleHeadElement(token);
			} else {
				handleContent(token);
			}
		}

		function handleDocumentTag(token: HtmlToken) {
			// close the head if there's another one before it
			const isInHead = step === IN_HEAD;
			if (token.name === 'html') {
				if (isInHead) addTags(token, AFTER_HEAD);
				step = BEFORE_HEAD;
				isHeadExplicit = false;
			} else if (token.name === 'head') {
				addTags(token, isInHead ? AFTER_HEAD : BEFORE_HEAD);
				step = IN_HEAD;
				isHeadExplicit = true;
			} else {
				addTags(token, AFTER_HEAD);
				isDone = true;
			}
		}

		function handleHeadElement(token: HtmlToken) {
			if (step >= IN_HEAD) return;
			const next = findNextTag(token);
			if (next !== 'html' && next !== 'head') addTags(token, IN_HEAD);
		}

		function handleContent(token: HtmlToken) {
			// Many documents have something in their head that doesn't belong there. The head goes on after it.
			if (step === IN_HEAD && isHeadExplicit) return;
			const next = findNextTag(token);
			if (next === 'body' || next === 'frameset') addTags(token, AFTER_HEAD);
			else if (!next || step >= IN_HEAD) addTags(token, AFTER_HEAD, '<body>');
		}

		/** Adds the tags that are missing until the given step, in front of the token. */
		function addTags(token: HtmlToken, nextStep: number, body = '') {
			const tags = TAGS.slice(step, nextStep).join('') + body;
			step = Math.max(step, nextStep);
			isDone ||= !!body;
			if (!tags) return;
			if (token.start > written) controller.enqueue(bytes.subarray(written, token.start));
			written = token.start;
			controller.enqueue(encoder.encode(tags));
		}

		/** Returns the name of the next document tag, if it has arrived already. */
		function findNextTag(token: HtmlToken): string | undefined {
			if (nextTag === undefined || (nextTag && nextTag.start < token.start)) {
				nextTag = null;
				const scanner = new HtmlScanner();
				scanner.position = token.start;
				// An <svg> can have a <body> of its own, in a <foreignObject>.
				let depth = 0;
				for (let next; !nextTag && (next = scanner.next(html));) {
					if (/^(?:svg|template)$/.test(next.name)) depth += next.type === 'start tag' ? 1 : -1;
					else if (depth === 0 && next.type === 'start tag' && DOCUMENT_TAG.test(next.name)) nextTag = next;
				}
			}
			return nextTag?.name;
		}
	}

	const body = response.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				if (isDone) return controller.enqueue(chunk);
				const bytes = toBytes(chunk);
				transform(unread.length ? concat(unread, bytes) : bytes, controller);
			},
			flush(controller) {
				if (isDone) return;
				if (isDocument && !scanner.isUnfinished && templateDepth === 0) {
					controller.enqueue(encoder.encode(TAGS.slice(step).join('') + '<body>'));
				}
				if (unread.length) controller.enqueue(unread);
			},
		}),
	);
	return new Response(body, response);
}

/** A fragment endpoint can be a function, and its response can have other chunks than one of `fetch()`. */
function toBytes(chunk: ArrayBuffer | ArrayBufferView): Uint8Array {
	if (chunk instanceof Uint8Array) return chunk;
	return ArrayBuffer.isView(chunk)
		? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
		: new Uint8Array(chunk);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	const bytes = new Uint8Array(a.length + b.length);
	bytes.set(a);
	bytes.set(b, a.length);
	return bytes;
}
