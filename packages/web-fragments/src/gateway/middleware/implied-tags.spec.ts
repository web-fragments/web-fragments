import { describe, expect, test } from 'vitest';
import { addImpliedTags } from './implied-tags';

function respondWith(chunks: Uint8Array[]): Response {
	return new Response(
		new ReadableStream({
			start(controller) {
				chunks.forEach((chunk) => controller.enqueue(chunk));
				controller.close();
			},
		}),
	);
}

function completeAtOnce(html: string): Promise<string> {
	return addImpliedTags(respondWith([new TextEncoder().encode(html)])).text();
}

function completeByteByByte(html: string): Promise<string> {
	return addImpliedTags(respondWith(Array.from(new TextEncoder().encode(html), (byte) => Uint8Array.of(byte)))).text();
}

/** Completes a document, and checks that it doesn't matter how much of it arrives at once. */
async function complete(html: string): Promise<string> {
	const completed = await completeAtOnce(html);
	expect(await completeByteByByte(html)).toBe(completed);
	return completed;
}

const DOCTYPE = '<!doctype html>';

describe('addImpliedTags()', () => {
	test('a document without any of the tags', async () => {
		expect(await complete(`${DOCTYPE}\n<title>a</title>\n<script src="a.js"></script>\n<p>b</p>`)).toBe(
			`${DOCTYPE}\n<html><head><title>a</title>\n<script src="a.js"></script>\n</head><body><p>b</p>`,
		);
	});

	test('a document with some of the tags', async () => {
		expect(await complete('<html lang="en"><head><title>a</title><body class="b">c</body></html>')).toBe(
			'<html lang="en"><head><title>a</title></head><body class="b">c</body></html>',
		);
		expect(await complete('<head id="a"><title>b</title></head> c')).toBe(
			'<html><head id="a"><title>b</title></head> <body>c',
		);
		expect(await complete('<html><title>a</title><body>b')).toBe('<html><head><title>a</title></head><body>b');
		expect(await complete('<html><body>a')).toBe('<html><head></head><body>a');
		expect(await complete('<body>a')).toBe('<html><head></head><body>a');
		expect(await complete('<html></html>')).toBe('<html><head></head><body></html>');
		expect(await complete(`${DOCTYPE}<title>a</title></body></html>`)).toBe(
			`${DOCTYPE}<html><head><title>a</title></head><body></body></html>`,
		);
		expect(await complete(DOCTYPE)).toBe(`${DOCTYPE}<html><head></head><body>`);
	});

	test.each([
		`${DOCTYPE}\n<html>\n<head>\n<title>a</title>\n</head>\n<body>\n<p>b</p>\n</body>\n</html>`,
		'<html><head></head><body><html><head></head><p>a',
		'<html><head></head><frameset><frame></frameset></html>',
	])('a document with all of the tags stays the same: %j', async (html) => {
		expect(await complete(html)).toBe(html);
	});

	test.each(['', ' ', '<!-- a -->', 'a', '<p>a</p>', '<title>a</title><p>b</p>', '<header>a</header>', '</p>', '<p'])(
		'html that is only a part of a document stays the same: %j',
		async (html) => {
			expect(await complete(html)).toBe(html);
		},
	);

	test.each([
		'<!-- <body> -- > -->',
		'<!--><!--->',
		'<?php > </>',
		'<META content="><body>" a = \'><body>\' b=c"d e"f>',
		'<title><body> &lt; </titles></TITLE\n>',
		'<style>a > b::after { content: "<body>" } </style >',
		'<script>"<body></scripts>"</script>',
		'<script><!-- <script> </script> <body> --></script>',
		'<script><!-- <script> --> </script>',
		'<script><!--> <script> </script>',
		'<noscript><img></noscript>',
		'<template>a<template></template><p><script></template></script></template>',
		'<template><html><head></head><body>a</body></html></template>',
		'<base href="/"><link rel="stylesheet" href="a.css">',
		'<noframes><body></noframes>',
	])('finds the end of %j', async (html) => {
		expect(await complete(`${DOCTYPE}${html}<p>é`)).toMatch(/^[^]*<\/head><body><p>é$/);
		expect(await complete(`${DOCTYPE}<html><head>${html}<body>é`)).toBe(`${DOCTYPE}<html><head>${html}</head><body>é`);
	});

	test.each(['é', '🙂', '<', '< a', '<h1>', '<heading>', '<bodyguard>', '<svg><title>a</title></svg>'])(
		'%j starts the body',
		async (html) => {
			expect(await complete(`${DOCTYPE}<meta>${html}`)).toBe(`${DOCTYPE}<html><head><meta></head><body>${html}`);
		},
	);

	test('a byte order mark is not text', async () => {
		const completed = await complete(`\uFEFF${DOCTYPE}<title>a</title>`);
		expect(completed).toBe(`${DOCTYPE}<html><head><title>a</title></head><body>`);
	});

	test('removes the doctype and the byte order mark', async () => {
		const remove = (chunks: Uint8Array[]) => addImpliedTags(respondWith(chunks), { removeDoctype: true }).text();
		for (const [html, expected] of [
			[`${DOCTYPE}<title>a</title><p>b`, '<html><head><title>a</title></head><body><p>b'],
			[
				`\uFEFF<!-- a --> <!DOCTYPE html PUBLIC "b">\n<html><head></head><body>é`,
				'<!-- a --> \n<html><head></head><body>é',
			],
			[DOCTYPE, '<html><head></head><body>'],
			['<!doctype html', ''],
			['\uFEFF<p>a</p>', '<p>a</p>'],
			// these aren't at the start of the document
			[`<!-- ${DOCTYPE} --><p>${DOCTYPE}`, `<!-- ${DOCTYPE} --><p>${DOCTYPE}`],
			[`${DOCTYPE}<body>\uFEFF${DOCTYPE}`, `<html><head></head><body>\uFEFF${DOCTYPE}`],
		]) {
			const bytes = new TextEncoder().encode(html);
			expect(await remove([bytes])).toBe(expected);
			expect(await remove(Array.from(bytes, (byte) => Uint8Array.of(byte)))).toBe(expected);
		}
	});

	test('what does not belong in an explicit <head> stays there', async () => {
		const html = '<html><head>a<img><title>b</title></head><body class="c">d</body></html>';
		expect(await complete(html)).toBe(html);
	});

	test.each([
		`${DOCTYPE}<script></script><meta><html lang="en"><head><title>a</title></head><body>b`,
		`${DOCTYPE}<br><b>Warning</b><html lang="en"><head><title>a</title></head><body>b`,
		'<html><script></script><head id="a"><title>b</title></head><body>c',
		'<html><head></head><img><noscript><img></noscript><body class="a">b',
		'<html><head></head></html><html lang="en"><head></head><body class="a">b',
		'<html><head></head></body><body class="a">b',
	])('a tag is not added early if the real one has arrived: %j', async (html) => {
		expect(await completeAtOnce(html)).toBe(html);
	});

	test('the body starts at its own tag if that has arrived', async () => {
		expect(await completeAtOnce(`${DOCTYPE}<title>a</title><div></div>b<body class="c">d`)).toBe(
			`${DOCTYPE}<html><head><title>a</title></head><div></div>b<body class="c">d`,
		);
		// these aren't tags of the document
		const content =
			'<p><!-- <body> --><a title="<body>"><script>"<body>"</script><svg><foreignObject><body></body></foreignObject></svg>';
		expect(await completeAtOnce(DOCTYPE + content)).toBe(`${DOCTYPE}<html><head></head><body>${content}`);
	});

	test('a tag that arrives after the element was added starts a new element', async () => {
		expect(await completeByteByByte(`${DOCTYPE}<script></script><html lang="en"><head></head><body>a`)).toBe(
			`${DOCTYPE}<html><head><script></script></head><html lang="en"><head></head><body>a`,
		);
		expect(await completeByteByByte('<html><title>a</title><head id="b"><meta></head><body>c')).toBe(
			'<html><head><title>a</title></head><head id="b"><meta></head><body>c',
		);
	});

	test('a document in another one', async () => {
		const inner = '<html><head></head><body>b</body></html>';
		expect(await complete(`<html><head></head><h1>a</h1>${inner}`)).toBe(`<html><head></head><body><h1>a</h1>${inner}`);
		expect(await complete('<html><head><title>a</title><html lang="en"><title>b</title><p>c')).toBe(
			'<html><head><title>a</title></head><html lang="en"><head><title>b</title></head><body><p>c',
		);
	});

	test('chunks that are not a Uint8Array', async () => {
		const { buffer } = new TextEncoder().encode(`${DOCTYPE}<p>a`);
		const chunks = [buffer.slice(0, 5), new DataView(buffer, 5)] as unknown as Uint8Array[];
		expect(await addImpliedTags(respondWith(chunks)).text()).toBe(`${DOCTYPE}<html><head></head><body><p>a`);
	});

	test('nothing that can be passed on waits for the rest of the document', async () => {
		const document = new TransformStream<Uint8Array, Uint8Array>();
		const writer = document.writable.getWriter();
		const reader = addImpliedTags(new Response(document.readable)).body!.getReader();
		const send = async (html: string) => {
			void writer.write(new TextEncoder().encode(html));
			return new TextDecoder().decode((await reader.read()).value);
		};
		for (const part of [
			`${DOCTYPE}<html><head><script src="a.js"></script>`,
			'<style>a {} </st',
			'yle><link href="a.css',
			'"><!-- a -',
			'->',
		]) {
			expect(await send(part)).toBe(part);
		}
		// it could be a <body>
		expect(await send('<title>a</title><b')).toBe('<title>a</title>');
		expect(await send('ody>')).toBe('</head>');
	});

	// runs into the timeout if every chunk starts to read the tag from the beginning
	test.each([1, 5000])('a tag of 5 MB in chunks of %j kB', async (size) => {
		const chunk = new TextEncoder().encode('a'.repeat(size * 1000));
		const chunks = Array.from({ length: 5000 / size }, () => chunk);
		const start = new TextEncoder().encode(`${DOCTYPE}<html><head><link href=`);
		const completed = await addImpliedTags(respondWith([start, ...chunks])).arrayBuffer();
		expect(completed.byteLength).toBe(start.length + 5_000_000);
	});

	test('a response without a body', () => {
		const response = new Response(null, { status: 204 });
		expect(addImpliedTags(response)).toBe(response);
	});
});
