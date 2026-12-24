export type HtmlToken = {
	type: 'doctype' | 'start tag' | 'end tag' | 'text';
	/** The lowercase name of a tag, cut off after 10 characters. */
	name: string;
	/** The position of the first character. */
	start: number;
};

/** The first characters of a token, as many as it takes to tell what it is. */
const TOKEN_START =
	/(?<skipped>[\t\n\f\r ]+|\u00EF\u00BB\u00BF|<!---?>)|(?<comment><!--)|(?<doctype><!doctype)|(?<bogusComment><(?:!|\?|\/(?=[^a-z])))|<(?<slash>\/?)(?<name>[a-z][^\t\n\f\r />]{0,9})/iy;
/** The end of a chunk with too few of these characters. */
const INCOMPLETE_TOKEN_START = /(?:<(?:!(?:-{0,3}|[a-z]{0,6})|\/?(?:[a-z][^\t\n\f\r />]{0,8})?)|\u00EF\u00BB?)$/iy;

/** Browsers treat everything in these elements as text, up to the end tag. */
const TEXT_ELEMENT = /^(?:iframe|noembed|noframes|noscript|script|style|textarea|title|xmp)$/;

/** Returns the position of the end that it looks for, or -1 to go on in the next chunk. */
type FindEnd = (html: string, position: number) => number;

/**
 * Finds the tags in html that arrives in chunks. It follows the same rules as browsers, so it isn't confused by a
 * `<body>` in a comment, a script or an attribute. But it doesn't know SVG and MathML, which have some rules of their own.
 *
 * See https://html.spec.whatwg.org/multipage/parsing.html#tokenization
 */
export class HtmlScanner {
	/** Where to go on. When a chunk has no more tokens, put what's left from here on in front of the next chunk. */
	position = 0;
	#unfinished: FindEnd[] = [];

	/** Whether the html so far ends in the middle of a tag, a comment or a text element such as `<script>`. */
	get isUnfinished(): boolean {
		return this.#unfinished.length > 0;
	}

	next(html: string): HtmlToken | undefined {
		while (true) {
			while (this.#unfinished.length) {
				const end = this.#unfinished[0](html, this.position);
				this.position = end === -1 ? html.length : end;
				if (end === -1) return;
				this.#unfinished.shift();
			}

			const start = this.position;
			TOKEN_START.lastIndex = INCOMPLETE_TOKEN_START.lastIndex = start;
			if (start === html.length || INCOMPLETE_TOKEN_START.test(html)) return;

			const token = TOKEN_START.exec(html)?.groups;
			if (!token) {
				const end = html.indexOf('<', start + 1);
				this.position = end === -1 ? html.length : end;
				return { type: 'text', name: '', start };
			}
			this.position = TOKEN_START.lastIndex;
			if (token.name) {
				const name = token.name.toLowerCase();
				this.#unfinished.push(createFindEndOfTag());
				if (!token.slash && TEXT_ELEMENT.test(name)) {
					this.#unfinished.push(createFindEndOfText(name), createFindEndOfTag());
				}
				return { type: token.slash ? 'end tag' : 'start tag', name, start };
			}
			if (token.comment) this.#unfinished.push(createFind(/--!?>/g, 3));
			if (token.doctype || token.bogusComment) this.#unfinished.push(createFind(/>/g, 0));
			if (token.doctype) return { type: 'doctype', name: '', start };
		}
	}
}

/**
 * Finds the end of a match, also if the match is split between two chunks.
 *
 * @param overlap - How many characters of a match can be in the previous chunk.
 * @param isEnd - Whether a match is the end. It can change `pattern.lastIndex`, where the search goes on.
 */
function createFind(pattern: RegExp, overlap: number, isEnd?: (match: RegExpExecArray) => boolean): FindEnd {
	let previous = '';
	return (chunk, position) => {
		const html = previous + chunk;
		pattern.lastIndex = position;
		for (let match; (match = pattern.exec(html)); position = pattern.lastIndex) {
			if (!isEnd || isEnd(match)) return pattern.lastIndex - previous.length;
		}
		previous = html.slice(Math.max(position, html.length - overlap));
		return -1;
	};
}

/** Finds the end of the name in the end tag of a text element. */
function createFindEndOfText(name: string): FindEnd {
	if (name !== 'script') {
		return createFind(new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi'), name.length + 2);
	}
	// In `<!-- <script> </script> -->`, the end tag belongs to the start tag before it.
	let isInComment = false;
	let isInNestedScript = false;
	const pattern = /<!--|-->|<\/?script(?=[\t\n\f\r />])/gi;
	return createFind(pattern, 8, ({ 0: match, index }) => {
		if (match === '<!--') {
			isInComment = true;
			// `<!-->` is a complete comment
			pattern.lastIndex = index + 2;
		} else if (match === '-->') {
			isInComment = isInNestedScript = false;
		} else if (match[1] !== '/') {
			isInNestedScript = isInComment;
		} else if (isInNestedScript) {
			isInNestedScript = false;
		} else {
			return true;
		}
		return false;
	});
}

/** Finds the end of a tag, after its name or a part of the name. */
function createFindEndOfTag(): FindEnd {
	type State = 'tag name' | 'space' | 'name' | 'space after name' | 'equals sign' | 'value' | '"' | "'";
	let state: State = 'tag name';

	return (html, position) => {
		for (; position < html.length; position++) {
			const char = html[position];
			if (state === '"' || state === "'") {
				position = html.indexOf(state, position);
				if (position === -1) return -1;
				state = 'space';
			} else if (char === '>') {
				return position + 1;
			} else if (/[\t\n\f\r ]/.test(char)) {
				if (state === 'name') state = 'space after name';
				else if (state === 'tag name' || state === 'value') state = 'space';
			} else if (state === 'equals sign') {
				state = char === '"' || char === "'" ? char : 'value';
			} else if (state !== 'value') {
				if (char === '/') state = 'space';
				else if (char === '=' && (state === 'name' || state === 'space after name')) state = 'equals sign';
				else if (state !== 'tag name') state = 'name';
			}
		}
		return -1;
	};
}
