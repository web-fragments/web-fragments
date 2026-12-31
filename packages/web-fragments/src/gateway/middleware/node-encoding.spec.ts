import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';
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
		// a client that sent none gets uncompressed html, so the upstream is sent none either
		[null, null],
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
		[null, 'br', false],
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
		for (const wfDecompress of [true, false]) {
			const response = await receiveResponse(
				new Response(html, { headers: { [DECODED_ENCODING_HEADER]: 'gzip' } }),
				wfDecompress,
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

describe('receiveResponse() with unusual bodies', () => {
	const html = '<p>' + 'some html '.repeat(500) + '</p>';
	const respond = (body: BodyInit | null, encoding: string, init: ResponseInit = {}) =>
		new Response(body, { ...init, headers: { 'content-type': 'text/html', 'content-encoding': encoding } });

	test.each(['none', 'identity', 'utf-8', 'UTF8', 'binary'])(
		'takes "%s" for a body that is not encoded',
		async (value) => {
			const response = await receiveResponse(respond(html, value), true, 'encoded');
			expect(await response.text()).toBe(html);
		},
	);

	test.each(zstd ? ['gzip', 'deflate', 'br', 'zstd'] : ['gzip', 'deflate', 'br'])(
		'takes a %s body without a single byte for an empty one',
		async (encoding) => {
			const response = await receiveResponse(respond(new Uint8Array(0), encoding), true, 'encoded');
			expect(await response.text()).toBe('');
		},
	);

	test.each([
		['zlib', zlib.deflateSync],
		['raw', zlib.deflateRawSync],
	])('decodes a %s deflate body that is followed by other bytes', async (_format, deflate) => {
		const body = new Uint8Array(Buffer.concat([deflate(html), Buffer.from('trailing bytes')]));
		const response = await receiveResponse(respond(body, 'deflate'), true, 'encoded');
		expect(await response.text()).toBe(html);
	});

	test("cancels a body once the encoded data has ended, or if it can't decode the encoding", async () => {
		for (const [encoding, bytes] of [
			['deflate', zlib.deflateSync(html)],
			['x-unknown', Buffer.from('unknown')],
		] as const) {
			let cancelled = false;
			// a body that never ends holds on to its connection until it is cancelled
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array(Buffer.concat([bytes, Buffer.from('trailing bytes')])));
				},
				cancel() {
					cancelled = true;
				},
			});

			const received = receiveResponse(respond(body, encoding), true, 'encoded');
			if (encoding === 'deflate') expect(await (await received).text()).toBe(html);
			else await expect(received).rejects.toThrow(`can't decode content-encoding "x-unknown"`);

			await vi.waitFor(() => expect(cancelled).toBe(true));
		}
	});

	test('reads an encoded body only as fast as the decoded one is read', async () => {
		// more than the buffers along the way hold
		const encoded = zlib.deflateSync(randomBytes(4 * 1024 * 1024));
		let bytesRead = 0;
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					if (bytesRead >= encoded.length) return controller.close();
					const chunk = new Uint8Array(encoded.subarray(bytesRead, bytesRead + 1024));
					bytesRead += chunk.length;
					controller.enqueue(chunk);
				},
			},
			{ highWaterMark: 0 },
		);

		const response = await receiveResponse(respond(body, 'deflate'), true, 'encoded');
		const reader = response.body!.getReader();
		await reader.read();
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(bytesRead).toBeLessThan(encoded.length / 2);
		await reader.cancel();
	});

	test('rejects a part of the html that is going to be rewritten', async () => {
		await expect(receiveResponse(respond('<p>', 'identity', { status: 206 }), true, 'encoded')).rejects.toThrow(
			'206 Partial Content',
		);
	});
});

describe('createEncoder()', () => {
	test.each(['gzip', 'deflate'])('does not make %s html that trickles in much bigger', async (encoding) => {
		const rows = Array.from(
			{ length: 40 },
			(_, i) => `<tr class="row"><td>product ${i}</td><td>price ${i * 7}</td></tr>`,
		);
		const encoder = createEncoder(encoding)!;
		const chunks: Buffer[] = [];
		encoder.on('data', (chunk) => chunks.push(chunk));
		const ended = new Promise((resolve) => encoder.on('end', resolve));
		for (const row of rows) {
			encoder.write(row);
			await new Promise((resolve) => setTimeout(resolve, 15));
		}
		encoder.end();
		await ended;

		const encoded = Buffer.concat(chunks);
		expect((encoding === 'gzip' ? zlib.gunzipSync(encoded) : zlib.inflateSync(encoded)).toString()).toBe(rows.join(''));
		// a full flush after each row forgets the rows before it, and more than doubles this
		expect(encoded.length).toBeLessThan(rows.join('').length / 2);
	});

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

	test.each(['gzip', 'deflate', 'br', ...(zstd ? ['zstd'] : [])])(
		'stops reading html that trickles in when nobody reads the %s output',
		async (encoding) => {
			const encoder = createEncoder(encoding)!;
			const chunk = randomBytes(64 * 1024);
			let accepted = 0;
			let stop = false;
			const writing = (async () => {
				while (!stop) {
					// longer than the flush interval, so the timer produces the output and not the write
					await new Promise((resolve) => setTimeout(resolve, 12));
					await new Promise<void>((resolve) => encoder.write(chunk, () => resolve()));
					accepted++;
				}
			})();

			await new Promise((resolve) => setTimeout(resolve, 500));
			const acceptedBefore = accepted;
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(accepted).toBe(acceptedBefore);
			expect(encoder.readableLength).toBeLessThan(4 * chunk.length);

			// it goes on once somebody reads, and nothing is lost
			stop = true;
			const output: Buffer[] = [];
			encoder.on('data', (data) => output.push(data));
			await writing;
			encoder.end();
			await new Promise((resolve) => encoder.once('end', resolve));
			const decode = {
				gzip: zlib.gunzipSync,
				deflate: zlib.inflateSync,
				br: zlib.brotliDecompressSync,
				zstd: zlib.zstdDecompressSync,
			}[encoding]!;
			expect(decode(Buffer.concat(output)).equals(Buffer.concat(Array(accepted).fill(chunk)))).toBe(true);
		},
	);

	test(`returns nothing for an encoding it can't produce`, () => {
		expect(createEncoder('compress')).toBeUndefined();
		expect(createEncoder('gzip, br')).toBeUndefined();
	});
});

describe('receiveResponse() on a response that an app rebuilt from one of fetch()', () => {
	test('should keep the body readable once the response of fetch() is garbage collected', async () => {
		v8.setFlagsFromString('--expose-gc');
		const server = http.createServer((_req, res) => {
			res.end('<p>fragment</p>');
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;
		const rebuild = async () => new Response((await fetch(`http://127.0.0.1:${port}`)).body);

		const response = await receiveResponse(await rebuild(), undefined, 'unknown');
		for (let i = 0; i < 2; i++) {
			vm.runInNewContext('gc')();
			await new Promise((resolve) => setTimeout(resolve, 5));
		}

		expect(await response.text()).toBe('<p>fragment</p>');
		server.close();
		server.closeAllConnections();
	});
});
