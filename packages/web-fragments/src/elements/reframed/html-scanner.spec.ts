import { describe, expect, it } from 'vitest';
import { HtmlScanner } from './html-scanner';

// cspell:ignore noscripts textareas

/** Scans chunks of html like the mirror does, if the parser creates an element for each tag and doesn't close it. */
function scan(chunks: string[]) {
	const scanner = new HtmlScanner();
	const parts: { type?: string; html: string; isIn: string[] }[] = [];
	let html = '';
	for (const [index, chunk] of chunks.entries()) {
		html += chunk;
		while (html) {
			const part = scanner.next(html, index === chunks.length - 1);
			if (!part) break;
			if (part.type === 'start-tag') scanner.enter(part.name!);
			else if (part.type) scanner.leave();
			const isIn = ['script', 'style', 'template'].filter((name) => scanner.isIn(name));
			parts.push({ type: part.type, html: html.slice(0, part.length), isIn });
			html = html.slice(part.length);
		}
	}
	expect(html).toBe('');
	return parts;
}

const partsOf = (html: string) => scan([html]).map((part) => part.html);

describe('HtmlScanner', () => {
	it('stops at the end of each script', () => {
		expect(partsOf('<p>a</p><script>1</script><p>b</p><script src="a.js"></SCRIPT >c')).toEqual([
			'<p>a</p><script>1',
			'</script>',
			'<p>b</p><script src="a.js">',
			'</SCRIPT >',
			'c',
		]);
	});

	it('returns html without scripts in one part', () => {
		const html =
			'<!DOCTYPE html><title>a</title><table><tr><td>1 < 2</table><style>a > b {}</style><textarea></textarea>';
		expect(partsOf(html)).toEqual([html]);
	});

	it.each([
		['a comment', '<!-- <script></script><noscript> -->'],
		['a short comment', '<!--><!---><!-- a --!>'],
		['an attribute', `<p title="<script></script>" class='<noscript>'></p>`],
		['an attribute of an end tag', '<h1></h1 title="<textarea>"><my-a></my-a class="<script>">'],
		['a text', '<title><script></script></title><textarea><noscript></textarea><style><noscript></style>'],
		['a text that has the start of an end tag', '<textarea></text</textareas><script></script></textarea>'],
		['the name of an element', '<scripts></scripts><noscripts></noscripts>'],
		['the name of an end tag', '<p></p<textarea></p<script>'],
		['a name with a no-break space', '<script\u00a0></script\u00a0><textarea\u00a0a="b">'],
	])('ignores tags in %s', (_, html) => {
		expect(partsOf(`${html}<script>1</script>`)).toEqual([`${html}<script>1`, '</script>']);
	});

	it.each([
		['<noscript>'],
		['<noscript title="a>b">'],
		[`<noscript title=don't>`],
		['<noscript data-a="1<2" hidden>'],
		[`<noscript title = 'a"b>'>`],
		['<NOSCRIPT\n>'],
	])('separates the content of %s', (startTag) => {
		expect(scan([`a${startTag}<p title="</noscript>">b</noscript >c`])).toEqual([
			{ html: 'a', isIn: [] },
			{ type: 'start-tag', html: startTag, isIn: [] },
			{ type: 'noscript-content', html: '<p title="</noscript>', isIn: [] },
			{ html: '">b</noscript >c', isIn: [] },
		]);
	});

	it.each([
		['a quote that starts an attribute name', '<p ="a><i title=a"b>'],
		['a slash before a quote', '<p title/="a>'],
		['an end tag with a space', '<title>a</title ><textarea></textarea\n>'],
		['an end tag with attributes', '<style></style title="</style>"><textarea></textarea/ a=\'>\'>'],
		['an unquoted value with a quote', `<p title=don't class=a"b>`],
	])('finds the script after %s', (_, html) => {
		expect(partsOf(`${html}<script>1</script>`)).toEqual([`${html}<script>1`, '</script>']);
	});

	it('knows whether an end tag is part of a script', () => {
		const endsScript = (text: string, chunks = [`<script>${text}`]) => {
			const scanner = new HtmlScanner();
			for (const chunk of chunks) for (let html = chunk; html;) html = html.slice(scanner.next(html, false)!.length);
			return scanner.endsScript('</script>');
		};
		expect(endsScript('1')).toBe(true);
		expect(endsScript('<!-- ')).toBe(true);
		expect(endsScript('<!-- <script> ')).toBe(false);
		expect(endsScript('<!-- <script> -->')).toBe(true);
		expect(endsScript('<!--> <script> ')).toBe(true);
		expect(endsScript('<!-- <scripts> ')).toBe(true);
		expect(endsScript('', ['<script><!-- <scr', 'ipt> '])).toBe(false);
	});

	it('knows whether the html ends in a script, a style or a template', () => {
		const lastOf = (html: string) => scan([html, ' ']).at(-2)!.isIn;
		expect(lastOf('<style>a')).toEqual(['style']);
		expect(lastOf('<style>a</style>b')).toEqual([]);
		expect(lastOf('<script>a')).toEqual(['script']);
		expect(lastOf('<template>a')).toEqual(['template']);
		expect(lastOf('<template><template></template>a')).toEqual(['template']);
		expect(lastOf('<template><style>a')).toEqual(['style', 'template']);
		expect(lastOf('<template><!-- </template> --><p title="</template>">a')).toEqual(['template']);
		expect(lastOf('<template></template></template>a')).toEqual([]);
	});

	it('separates tags that close the element right away in an svg', () => {
		expect(scan(['<svg><title/>a']).map(({ type, html }) => [type, html])).toEqual([
			[undefined, '<svg>'],
			['start-tag', '<title/>'],
			[undefined, 'a'],
		]);
	});

	it('separates tags whose content is not text in an svg, unless it makes no difference', () => {
		expect(partsOf('<svg><title>a</title><title><b>b</b></title></svg><title>c')).toEqual([
			'<svg><title>a</title>',
			'<title>',
			'<b>b</b></title></svg>',
			'<title>',
			'c',
		]);
	});

	it('stops at a declarative shadow root', () => {
		expect(partsOf('<div><template shadowrootmode="open"><p>a</p></template></div>')).toEqual([
			'<div><template shadowrootmode="open">',
			'<p>a</p></template></div>',
		]);
	});

	it('separates templates that fill in another part of the page', () => {
		const inner = '<template>c</template>';
		expect(partsOf(`<p>a</p><template\nfor="x">b${inner}</template>d<template id="for x">e</template>`)).toEqual([
			'<p>a</p>',
			'<template\nfor="x">',
			`b${inner}</template>`,
			'd<template id="for x">e</template>',
		]);
	});

	it.each([
		'<script>a</script foo',
		'<noscript>a</noscript foo',
		'<p>a</p><!-- a',
		'<p>a</p><a href="',
		'<',
		'</',
		'<!',
	])('returns everything at the end of %s', (html) => {
		expect(partsOf(html).join('')).toBe(html);
	});

	it('waits for the rest of a tag', () => {
		const html = `a<!-- b> --><p title="c>d">e</p ><h1></h1 title="<title>"><script src='f'>g</script><noscript title="h>i">j</noscript><style>k</style><template><title/>l</template><b>`;
		const joined = (chunks: string[]) => {
			// parts without a type can be split anywhere
			const parts = scan(chunks).map(({ type, html }) => ({ type, html }));
			return parts.reduce<typeof parts>((joined, part) => {
				const last = joined.at(-1);
				if (last && !last.type && !part.type) last.html += part.html;
				else joined.push(part);
				return joined;
			}, []);
		};
		const expected = joined([html]);
		for (let i = 1; i < html.length; i++) expect(joined([html.slice(0, i), html.slice(i)])).toEqual(expected);
		expect(joined(html.split(''))).toEqual(expected);
	});

	it('scans a long attribute that arrives in many parts only once', () => {
		const html = `<p title="${'a <b '.repeat(50_000)}">`;
		expect(scan(html.match(/[^]{1,20}/g)!)).toEqual([{ html, isIn: [] }]);
	});

	it('scans long attributes, comments and texts', () => {
		const long = 'a=">'.repeat(500_000);
		const html = `<p title='${long}'><!--${long}--><textarea>${long}</textarea><script>`;
		expect(partsOf(`${html}</script>`)).toEqual([html, '</script>']);
	});
});
