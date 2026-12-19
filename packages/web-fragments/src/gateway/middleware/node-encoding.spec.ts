import zlib from 'node:zlib';
import { describe, expect, test } from 'vitest';
import {
	DECODED_ENCODING_HEADER,
	acceptsEncoding,
	createEncoder,
	narrowAcceptEncoding,
	receiveResponse,
} from './node-encoding';

// node:zlib has zstd since Node.js 22.15
const zstd = typeof zlib.createZstdDecompress === 'function';
const all = zstd ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br';

describe('narrowAcceptEncoding()', () => {
	test.each([
		// the client's header, what the upstream is asked for
		[null, all],
		['gzip, deflate, br', 'gzip, deflate, br'],
		['gzip, deflate, br, zstd', all],
		['GZIP, x-gzip', 'GZIP, x-gzip'],
		['br;q=1.0, compress;q=0.9, gzip;q=0.5', 'br;q=1.0, gzip;q=0.5'],
		['gzip, identity;q=0', 'gzip, identity;q=0'],
		['*', all],
		['br, *;q=0.1', `br, gzip;q=0.1, deflate;q=0.1${zstd ? ', zstd;q=0.1' : ''}`],
		// nothing the gateway can decode is acceptable, so the html has to come uncompressed
		['compress', 'identity'],
		['', 'identity'],
		['gzip;q=0', 'identity'],
		['compress, *;q=0', 'identity'],
		['gzip;q=abc', 'identity'],
	])('narrows %j to %j', (acceptEncoding, expected) => {
		expect(narrowAcceptEncoding(acceptEncoding)).toBe(expected);
	});
});

describe('acceptsEncoding()', () => {
	test.each([
		[null, 'br', true],
		['gzip, br', 'br', true],
		['gzip, BR;q=0.5', 'br', true],
		['gzip', 'br', false],
		['br;q=0', 'br', false],
		['*', 'br', true],
		['br;q=0, *', 'br', false],
		['gzip, *;q=0', 'br', false],
		// a malformed q-value is rejected, like q=0
		['gzip;q=abc', 'gzip', false],
		['br;q=, gzip', 'br', false],
		['', 'gzip', false],
	])('a client that sent %j accepts %s: %s', (acceptEncoding, encoding, expected) => {
		expect(acceptsEncoding(acceptEncoding, encoding)).toBe(expected);
	});
});

describe('receiveResponse()', () => {
	const html = '<p>hello</p>'.repeat(100);
	const gzipped = () =>
		new Response(new Uint8Array(zlib.gzipSync(html)), {
			headers: { 'content-encoding': 'gzip', 'content-length': '42', etag: '"v1"', vary: 'Cookie' },
		});

	test('leaves a response that is passed through alone', async () => {
		const response = await receiveResponse(gzipped(), false, 'encoded');

		expect(Object.fromEntries(response.headers)).toEqual({
			'content-encoding': 'gzip',
			'content-length': '42',
			etag: '"v1"',
			vary: 'Cookie',
		});
		expect(zlib.gunzipSync(await response.arrayBuffer()).toString()).toBe(html);
	});

	test('decodes a response that is going to be rewritten, and notes the encoding it had', async () => {
		const response = await receiveResponse(gzipped(), true, 'encoded');

		expect(Object.fromEntries(response.headers)).toEqual({
			etag: 'W/"v1"',
			vary: 'Cookie, Accept-Encoding',
			[DECODED_ENCODING_HEADER]: 'gzip',
		});
		expect(await response.text()).toBe(html);
	});

	test('undoes stacked encodings in reverse order', async () => {
		const body = zlib.brotliCompressSync(zlib.deflateSync(html));
		const response = await receiveResponse(
			new Response(new Uint8Array(body), { headers: { 'content-encoding': 'deflate, br' } }),
			true,
			'unknown',
		);

		expect(await response.text()).toBe(html);
	});

	test('decodes a raw deflate stream, which some servers send', async () => {
		const response = await receiveResponse(
			new Response(new Uint8Array(zlib.deflateRawSync(html)), { headers: { 'content-encoding': 'deflate' } }),
			true,
			'encoded',
		);

		expect(await response.text()).toBe(html);
	});

	test('tells a body that was decoded already from one that is still encoded by its signature', async () => {
		const stale = new Response(html, { headers: { 'content-encoding': 'gzip', 'content-length': '42' } });

		const passedThrough = await receiveResponse(stale.clone(), false, 'unknown');
		expect(Object.fromEntries(passedThrough.headers)).toEqual({ 'content-type': 'text/plain;charset=UTF-8' });
		expect(await passedThrough.text()).toBe(html);

		const rewritten = await receiveResponse(stale, true, 'unknown');
		expect(rewritten.headers.get(DECODED_ENCODING_HEADER)).toBe('gzip');
		expect(rewritten.headers.has('content-encoding')).toBe(false);
		expect(await rewritten.text()).toBe(html);

		const encoded = await receiveResponse(gzipped(), false, 'unknown');
		expect(encoded.headers.get('content-encoding')).toBe('gzip');
		expect(zlib.gunzipSync(await encoded.arrayBuffer()).toString()).toBe(html);
	});

	test(`drops a copy of the internal header that an upstream sent`, async () => {
		for (const wfDecode of [true, false]) {
			const response = await receiveResponse(
				new Response(html, { headers: { [DECODED_ENCODING_HEADER]: 'gzip' } }),
				wfDecode,
				'encoded',
			);

			expect(response.headers.has(DECODED_ENCODING_HEADER)).toBe(false);
		}
	});

	test(`rejects for an encoding it can't decode, and for a body that isn't what its headers say`, async () => {
		await expect(
			receiveResponse(new Response('...', { headers: { 'content-encoding': 'compress' } }), true, 'encoded'),
		).rejects.toThrow(`the gateway can't decode content-encoding "compress"`);

		await expect(
			receiveResponse(new Response(html, { headers: { 'content-encoding': 'br' } }), true, 'encoded'),
		).rejects.toThrow(`couldn't decode content-encoding "br": `);
	});
});

describe('createEncoder()', () => {
	test.each(['gzip', 'x-gzip', 'deflate', 'br', ...(zstd ? ['zstd'] : [])])(
		'encodes %s, and flushes what it has without waiting for the end',
		async (encoding) => {
			const encoder = createEncoder(encoding)!;
			const decoder = {
				gzip: zlib.createGunzip,
				'x-gzip': zlib.createGunzip,
				deflate: zlib.createInflate,
				br: zlib.createBrotliDecompress,
				zstd: zlib.createZstdDecompress,
			}[encoding]!();
			encoder.pipe(decoder);

			encoder.write('first');
			const [first] = await new Promise<Buffer[]>((resolve) => decoder.once('data', (...args) => resolve(args)));
			expect(first.toString()).toBe('first');

			encoder.end('second');
			const [second] = await new Promise<Buffer[]>((resolve) => decoder.once('data', (...args) => resolve(args)));
			expect(second.toString()).toBe('second');
		},
	);

	test(`returns nothing for an encoding it can't produce`, () => {
		expect(createEncoder('compress')).toBeUndefined();
		expect(createEncoder('gzip, br')).toBeUndefined();
	});
});
