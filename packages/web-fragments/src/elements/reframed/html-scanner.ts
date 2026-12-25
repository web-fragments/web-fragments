/** Html up to a point where the mirror has to look at what the parser did with it. */
export type HtmlPart = {
	/**
	 * Set if only the parser knows what the part does:
	 * - `script-end-tag`: it can also be part of the script
	 * - `start-tag`: the parser can ignore the tag, or create an svg or MathML element, whose content isn't text
	 * - `noscript-content`: the content of a `<noscript>` with the end tag
	 */
	type?: 'script-end-tag' | 'start-tag' | 'noscript-content';
	length: number;
	/** The name of the element, for a `start-tag`. */
	name?: string;
	/** The length of the end tag, for a `noscript-content`. */
	endTagLength?: number;
};

/**
 * Splits html into parts that have at most one script, at the end.
 *
 * What looks like a tag can also be part of a comment, an attribute or a text, so this follows the tokenization rules of
 * the html standard as far as they matter here: https://html.spec.whatwg.org/multipage/parsing.html#tokenization
 */
export class HtmlScanner {
	/** The element that the html is in, if that contains only text. */
	#textElement: string | undefined;
	/** The text of the script that the html is in. Chromium adds it to the element with a delay. */
	#scriptText = '';
	/** Whether there was an svg or MathML element, so that a `<title>` could be in it. */
	#hasForeignElements = false;
	/** The length of the html that wasn't enough for a part. */
	#incompleteLength = 0;
	/** For each open template, whether it could fill in another part of the page, see `HtmlMirror`. */
	readonly #templates: boolean[] = [];

	get templateDepth(): number {
		return this.#templates.length;
	}

	/** Whether the html so far could end inside of a script, style or template. If this is false, then it doesn't. */
	isIn(name: string): boolean {
		return name === 'template' ? this.templateDepth > 0 : name === this.#textElement;
	}

	/** Must be called when a `start-tag` created an element that is open now. */
	enter(name: string) {
		if (name === 'template') this.#templates.push(false);
		else this.#textElement = name;
		this.#scriptText = '';
	}

	/** Whether the last part, a `script-end-tag`, ends the html script that the html is in. */
	endsScript(endTag: string): boolean {
		if (!isDoubleEscaped(this.#scriptText)) return true;
		this.#scriptText += endTag;
		return false;
	}

	/** Must be called when an end tag ended the script or the `<noscript>` that the html is in. */
	leave() {
		this.#textElement = undefined;
	}

	/**
	 * Returns the part that the html starts with. The next call must continue after it.
	 *
	 * @param atEnd whether nothing follows the html
	 * @returns undefined if more html is needed first, because it ends in the middle of a tag or a comment
	 */
	next(html: string, atEnd: boolean): HtmlPart | undefined {
		// A tag, a comment or a `<noscript>` ends with a `>`. This keeps us from scanning a long one again for each chunk.
		if (this.#incompleteLength && !atEnd && !html.includes('>', this.#incompleteLength)) {
			this.#incompleteLength = html.length;
			return undefined;
		}
		const part = this.#findPart(html, atEnd);
		// only a `<` can also turn out to be text
		this.#incompleteLength = part || html === '<' ? 0 : html.length;
		return part;
	}

	#findPart(html: string, atEnd: boolean): HtmlPart | undefined {
		const upTo = (length: number): HtmlPart | undefined => (length ? { length } : undefined);
		const all = () => upTo(html.length - (atEnd ? 0 : (PARTIAL_TAG.exec(html)?.[0].length ?? 0)));

		let position = 0;
		while (true) {
			if (this.#textElement) {
				const endTagIndex = findEndTag(html, this.#textElement, position);
				// 0 if the tag isn't complete
				const endOfTag = endTagIndex < 0 ? 0 : findEndOfTag(html, endTagIndex);
				if (this.#textElement === 'noscript') {
					if (!endOfTag && !atEnd) return undefined;
					const length = endOfTag || html.length;
					return { type: 'noscript-content', length, endTagLength: endTagIndex < 0 ? 0 : length - endTagIndex };
				}
				if (this.#textElement === 'script' && endTagIndex === 0) {
					if (endOfTag) return { type: 'script-end-tag', length: endOfTag };
					// the browser ignores it at the end of the html
					return atEnd ? all() : undefined;
				}
				if (this.#textElement === 'script' || !endOfTag) {
					const part = endTagIndex < 0 || (atEnd && !endOfTag) ? all() : upTo(endTagIndex);
					if (this.#textElement === 'script' && part) this.#scriptText += html.slice(position, part.length);
					return part;
				}
				this.#textElement = undefined;
				position = endOfTag;
			}

			TOKEN.lastIndex = position;
			const token = TOKEN.exec(html);
			if (!token) return all();
			const { 1: name, index } = token;
			const end = token[2] ?? token[3] ?? token[4] ?? token[5];
			if (!end) return atEnd ? all() : upTo(index);
			position = TOKEN.lastIndex;
			if (!name) continue;

			const lowerCaseName = name.toLowerCase();
			if (lowerCaseName === 'svg' || lowerCaseName === 'math') {
				this.#hasForeignElements = true;
				continue;
			}
			if (lowerCaseName === 'noscript' || this.#couldBeForeign(lowerCaseName, end, html, position)) {
				return index ? upTo(index) : { type: 'start-tag', length: position, name: lowerCaseName };
			}
			if (lowerCaseName === '/template') {
				if (this.#templates.pop()) return upTo(position);
			} else if (lowerCaseName === 'template') {
				// The mirror fills in what is mirrored already, and it must attach a declarative shadow root before the parser can
				// move the template to another element.
				const isPatch = /\sfor[\s=]/i.test(token[0]);
				if (isPatch && index) return upTo(index);
				this.#templates.push(isPatch);
				if (isPatch || /shadowrootmode/i.test(token[0])) return upTo(position);
			} else {
				this.enter(lowerCaseName);
			}
		}
	}

	/**
	 * Whether it makes a difference if a tag creates an svg or MathML element. It doesn't for the titles in most icons: they
	 * contain only text, and their end tag follows.
	 */
	#couldBeForeign(name: string, end: string, html: string, position: number): boolean {
		if (!this.#hasForeignElements || name === '/template') return false;
		if (end === '/>') return true;
		if (name === 'script' || name === 'template') return false;
		const nextTagIndex = html.indexOf('<', position);
		return nextTagIndex < 0 || findEndTag(html.slice(nextTagIndex, nextTagIndex + name.length + 3), name, 0) !== 0;
	}
}

/** What html treats as whitespace. `\s` also matches other characters. */
const SPACE = '\\t\\n\\f\\r ';

/** A `=` starts a value only after a name. Without a complete value, the name must not match either. */
const VALUE = `[${SPACE}]*=[${SPACE}]*(?:"[^"]*"|'[^']*'|[^${SPACE}>"'][^${SPACE}>]*|(?=>|$))`;
const ATTRIBUTE = `[^${SPACE}/>][^${SPACE}/>=]*(?:${VALUE}|(?![${SPACE}]*=))`;

/**
 * The rest of a tag without the `>` or `/>`, or as much as there is of it. A `>` can be part of a quoted attribute value, but
 * quotes don't have a meaning anywhere else.
 */
const ATTRIBUTES = `(?:[${SPACE}]+|/(?!>)|${ATTRIBUTE})*`;

/** Elements that contain only text, unless they are in an svg or MathML element, and templates, which aren't displayed. */
const NAMES = 'script|style|noscript|textarea|title|iframe|xmp|noembed|noframes|svg|math|template|/template';

/** The name of an end tag with attributes, which browsers parse and ignore. `</p<div>` is an end tag too. */
const END_TAG = `/[a-z][^${SPACE}/><]*(?=[${SPACE}/<])[^${SPACE}/>]*`;

/**
 * A start tag, an end tag that matters, a comment or a doctype. If it isn't complete, the group for its last characters is
 * empty.
 */
const TOKEN = new RegExp(
	`<(?:(?:(${NAMES})(?=[${SPACE}/>])|[a-z][^${SPACE}/>]*|${END_TAG})${ATTRIBUTES}(/?>)?|` +
		`!--(?:-?(>)|[^]*?--!?(>)|)|(?:[!?]|/[^a-z>])[^>]*(>)?)`,
	'gi',
);

/** What could become a tag once more html follows. */
const PARTIAL_TAG = new RegExp(`<(?:/(?:[a-z][^${SPACE}/>]*)?)?$`, 'i');

const REST_OF_END_TAG = new RegExp(`[a-z]+${ATTRIBUTES}(/?>)?`, 'iy');

/** Returns the index after the end tag that starts at an index, or 0 if the tag isn't complete. */
function findEndOfTag(html: string, index: number): number {
	REST_OF_END_TAG.lastIndex = index + 2;
	return REST_OF_END_TAG.exec(html)![1] ? REST_OF_END_TAG.lastIndex : 0;
}

/** Returns the index of the end tag of a text element, or -1. */
function findEndTag(html: string, name: string, position: number): number {
	const endTag = (endTags[name] ??= new RegExp(`</${name}(?=[${SPACE}/>])`, 'gi'));
	endTag.lastIndex = position;
	return endTag.exec(html)?.index ?? -1;
}

const endTags: Record<string, RegExp> = {};

/**
 * Checks if the text of a script ends in `<!-- <script>`, where the next `</script>` is part of the text:
 * https://html.spec.whatwg.org/multipage/parsing.html#script-data-double-escaped-state
 */
function isDoubleEscaped(text: string): boolean {
	const tokens = /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi;
	let state: 'none' | 'escaped' | 'double' = 'none';
	for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
		const token = match[0].toLowerCase();
		if (token === '-->') {
			state = 'none';
		} else if (token === '<!--') {
			if (state === 'none') state = 'escaped';
			// `<!-->` is a complete comment
			tokens.lastIndex -= 2;
		} else if (state === 'escaped' && token === '<script') {
			state = 'double';
		} else if (state === 'double' && token === '</script') {
			state = 'escaped';
		}
	}
	return state === 'double';
}
