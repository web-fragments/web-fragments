/**
 * Content encoding on Node.js: everything the Node.js middleware needs to act on the gateway's `wfDecode` intent.
 *
 * Node.js doesn't decode what an app or an origin sends, and doesn't encode what the gateway sends. So where the
 * gateway rewrites html, the Node.js middleware asks only for encodings it can decode, decodes the html as a stream,
 * and encodes the rewritten html again on the way out. Everything else is passed through as it is.
 */

import stream from 'node:stream';
import zlib from 'node:zlib';

/**
 * Names the encoding that was removed from a response the gateway is going to rewrite, so that the rewritten response
 * can be encoded in it again on the way out. The gateway builds a new Response when it rewrites one, and only headers
 * are carried over. The header is internal: a copy sent by an upstream is dropped, and it never reaches the client.
 */
export const DECODED_ENCODING_HEADER = 'x-wf-decoded-encoding';

// node:zlib has zstd since Node.js 22.15 and 23.8
const zstdAvailable = typeof zlib.createZstdDecompress === 'function';

/** The encodings that `*` in a client's header stands for. */
const ADVERTISED_ENCODINGS = ['gzip', 'deflate', 'br', ...(zstdAvailable ? ['zstd'] : [])];

/** Every encoding that can be decoded here. */
const DECODABLE_ENCODINGS = [...ADVERTISED_ENCODINGS, 'x-gzip'];

/** The encodings that Node.js `fetch()` always decodes. zstd depends on the Node.js version. */
const FETCH_DECODED_ENCODINGS = ['gzip', 'x-gzip', 'deflate', 'br'];

const { constants } = zlib;

function parseAcceptEncoding(acceptEncoding: string) {
	return acceptEncoding
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => {
			const [name, ...params] = entry.split(';').map((part) => part.trim());
			const q = params.find((param) => /^q=/i.test(param));
			// a q-value that isn't a number is rejected, like q=0
			const weight = q ? Number(q.slice(2)) : 1;
			return { name: name.toLowerCase(), entry, q: q ? `;${q}` : '', acceptable: weight > 0 };
		});
}

/**
 * Reduces a client's `Accept-Encoding` to the encodings that can be decoded here, for a request whose response the
 * gateway is going to rewrite. A client that accepts none of them gets the html uncompressed.
 *
 * @param acceptEncoding the client's header, or null if it sent none
 * @returns the header to send upstream, or null to send none: a client that sent none gets the html uncompressed, as
 * it does for a response the gateway passes through
 */
export function narrowAcceptEncoding(acceptEncoding: string | null): string | null {
	if (acceptEncoding === null) return null;

	const entries = parseAcceptEncoding(acceptEncoding);
	const named = new Set(entries.map(({ name }) => name));
	const kept: string[] = [];
	let acceptsAny = false;

	for (const { name, entry, q, acceptable } of entries) {
		if (name === '*') {
			// stands for every encoding the client didn't name
			const unnamed = ADVERTISED_ENCODINGS.filter((encoding) => !named.has(encoding));
			kept.push(...unnamed.map((encoding) => encoding + q));
			acceptsAny ||= acceptable && unnamed.length > 0;
		} else if (DECODABLE_ENCODINGS.includes(name)) {
			kept.push(entry);
			acceptsAny ||= acceptable;
		} else if (name === 'identity') {
			kept.push(entry);
		}
	}

	return acceptsAny ? kept.join(', ') : 'identity';
}

/**
 * True if a client that sent this `Accept-Encoding` accepts the encoding, for html the gateway re-encodes.
 *
 * @param acceptEncoding the client's header, or null if it sent none. RFC 9110 lets a server then pick any encoding,
 * but the gateway sends such a client uncompressed html, like `negotiator` does.
 */
export function acceptsEncoding(acceptEncoding: string | null, encoding: string): boolean {
	if (acceptEncoding === null) return false;
	const entries = parseAcceptEncoding(acceptEncoding);
	const match = entries.find(({ name }) => name === encoding) ?? entries.find(({ name }) => name === '*');
	return match?.acceptable ?? false;
}

/**
 * Values of Content-Encoding that aren't encodings: the body isn't encoded. `none` is a common way to keep compression
 * middleware away from a streamed response, and the charsets are a common mistake. Browsers ignore them too.
 */
const NOT_AN_ENCODING = ['identity', 'none', 'binary', 'utf-8', 'utf8'];

/** The content encodings of a response, in the order they were applied. */
export function getContentEncodings(headers: Headers): string[] {
	return (headers.get('content-encoding') ?? '')
		.toLowerCase()
		.split(',')
		.map((encoding) => encoding.trim())
		.filter((encoding) => encoding && !NOT_AN_ENCODING.includes(encoding));
}

/** How a response relates to the encoding its headers name. */
export type BodyState =
	/** the headers are right: the body is encoded as they say */
	| 'encoded'
	/** the body was decoded already, and the headers still describe the encoded payload */
	| 'decoded'
	/** nobody knows yet: the body has to be looked at */
	| 'unknown';

/**
 * Receives a response on behalf of the gateway, which follows one rule: a body it asked to rewrite (`wfDecode`)
 * arrives decoded.
 *
 * - A response the gateway passes through is returned as it is. Only headers that are provably stale are dropped:
 *   those of a body that `fetch()` already decoded.
 * - A response the gateway rewrites is decoded as a stream. The encoding it had is noted in an internal header, so
 *   that the rewritten response can get it back on the way out.
 *
 * A body that can't be decoded rejects. Its first chunk is decoded before this resolves, so a wrong encoding or a
 * garbage body fails here, where the caller can still fall back. A failure later in the stream aborts the response,
 * like an origin that drops the connection.
 *
 * @param response the response of an app shell, a fragment's endpoint or an onSsrFetchError handler
 * @param wfDecode whether the gateway is going to rewrite the response
 * @param bodyState what is known about the body. A response built in this process says nothing reliable about
 *   itself: an app with compression middleware returns an encoded body with truthful headers, and a function that
 *   wraps `fetch()` returns a decoded one with stale headers.
 */
export async function receiveResponse(
	response: Response,
	wfDecode: boolean | undefined,
	bodyState: BodyState,
): Promise<Response> {
	const fetchedFrom = response.url;
	// an upstream doesn't get to set the internal header, and the headers have to be mutable
	response = new Response(response.body, response);
	response.headers.delete(DECODED_ENCODING_HEADER);
	// the request went out with a narrowed Accept-Encoding, so the response depends on that header
	if (wfDecode) addVaryAcceptEncoding(response.headers);

	const encodings = getContentEncodings(response.headers);
	if (wfDecode && response.status === 206) {
		// the gateway didn't ask for a range, and can't rewrite a part of the html
		response.body?.cancel().catch(() => {});
		throw new Error('expected all of the html, but got a part of it (206 Partial Content)');
	}
	if (!encodings.length) return response;
	// A response without a body (HEAD, 304) has nothing to decode, but describes the response to a GET.
	if (!response.body) return wfDecode ? noteDecoded(withoutEncodingHeaders(response, null), encodings) : response;
	// A range from the middle of an encoded body doesn't start with a signature. Its headers are taken at their word.
	if (response.status === 206) return response;

	let body: ReadableStream<Uint8Array> = response.body;
	const outermost = encodings.at(-1)!;

	if (bodyState === 'unknown') {
		if (fetchedFrom && encodings.every((encoding) => FETCH_DECODED_ENCODINGS.includes(encoding))) {
			// it came straight from fetch(), which decoded it
			bodyState = 'decoded';
		} else if (outermost in SIGNATURES) {
			// Text never starts with these bytes. This also settles zstd, which fetch() decodes from Node.js 24 on.
			const peeked = await peek(body, 4);
			body = peeked.body;
			bodyState = SIGNATURES[outermost](peeked.head) ? 'encoded' : 'decoded';
		} else {
			// br has no signature, and an unknown encoding may be anything, so the headers are taken at their word
			bodyState = 'encoded';
		}
	}

	if (bodyState === 'decoded') {
		const decodedResponse = withoutEncodingHeaders(response, body);
		return wfDecode ? noteDecoded(decodedResponse, encodings) : decodedResponse;
	}

	if (!wfDecode) return new Response(body, response);

	if (!encodings.every((encoding) => DECODABLE_ENCODINGS.includes(encoding))) {
		body.cancel().catch(() => {});
		throw new Error(`the gateway can't decode content-encoding "${encodings.join(', ')}"`);
	}

	let decodedBody: ReadableStream<Uint8Array>;
	try {
		decodedBody = await decodeBody(body, encodings);
	} catch (error) {
		throw new Error(`couldn't decode content-encoding "${encodings.join(', ')}": ${describeError(error)}`, {
			cause: error,
		});
	}
	return noteDecoded(withoutEncodingHeaders(response, decodedBody), encodings);
}

/** Notes the encoding that a response the gateway is going to rewrite had, see DECODED_ENCODING_HEADER. */
function noteDecoded(response: Response, encodings: string[]): Response {
	response.headers.set(DECODED_ENCODING_HEADER, encodings.join(', '));
	return response;
}

/**
 * Builds a response for a decoded body: drops the headers that described the encoded payload, and weakens a strong
 * ETag, as proxies do when they decode a response.
 */
function withoutEncodingHeaders(response: Response, body: ReadableStream<Uint8Array> | null): Response {
	const decodedResponse = new Response(body, response);
	// the digests cover the encoded bytes
	['content-encoding', 'content-length', 'content-digest', 'content-md5'].forEach((name) =>
		decodedResponse.headers.delete(name),
	);
	const etag = decodedResponse.headers.get('etag');
	if (etag && !etag.startsWith('W/')) decodedResponse.headers.set('etag', `W/${etag}`);
	return decodedResponse;
}

export function addVaryAcceptEncoding(headers: Headers) {
	const vary = (headers.get('vary') ?? '').toLowerCase().split(',');
	if (!vary.some((name) => ['accept-encoding', '*'].includes(name.trim()))) headers.append('vary', 'Accept-Encoding');
}

// zlib reports the reason in `code` or `message`, a stream that was cut off in `cause`
function describeError(error: unknown): string {
	const { message, cause } = (error ?? {}) as { message?: string; cause?: { message?: string } };
	return message || cause?.message || String(error);
}

/** Tells an encoded body from text by its first bytes. br has no signature. */
const SIGNATURES: Record<string, (head: Uint8Array) => boolean> = {
	// the gzip magic number
	gzip: ([first, second]) => first === 0x1f && second === 0x8b,
	'x-gzip': ([first, second]) => first === 0x1f && second === 0x8b,
	// a zlib header
	deflate: ([first = 0, second = 0]) => first === 0x78 && ((first << 8) | second) % 31 === 0,
	// the magic number of a zstd frame, or of a skippable frame (0x184D2A50 to 0x184D2A5F), both little-endian
	zstd: ([first = 0, second, third, fourth]) =>
		(first === 0x28 && second === 0xb5 && third === 0x2f && fourth === 0xfd) ||
		((first & 0xf0) === 0x50 && second === 0x2a && third === 0x4d && fourth === 0x18),
};

/** Reads at least `length` bytes of a stream, and returns them together with a stream of all of its bytes. */
async function peek(body: ReadableStream<Uint8Array>, length: number) {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let done = false;
	while (size < length && !done) {
		const result = await reader.read();
		done = result.done;
		if (result.value) {
			chunks.push(result.value);
			size += result.value.length;
		}
	}
	return { head: Buffer.concat(chunks), body: prepend(chunks, done ? undefined : reader) };
}

/** A stream of the chunks, followed by what is left to read. */
function prepend(chunks: Uint8Array[], reader?: ReadableStreamDefaultReader<Uint8Array>) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			chunks.forEach((chunk) => controller.enqueue(chunk));
			if (!reader) controller.close();
		},
		async pull(controller) {
			const { done, value } = await reader!.read();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel(reason) {
			return reader?.cancel(reason);
		},
	});
}

/**
 * Decodes a body as a stream. Resolves once the first decoded chunk is there, and rejects if the body can't be
 * decoded up to that point.
 */
async function decodeBody(body: ReadableStream<Uint8Array>, encodings: string[]): Promise<ReadableStream<Uint8Array>> {
	// stacked encodings are undone in reverse order
	for (const encoding of encodings.toReversed()) {
		const peeked = await peek(body, 1);
		// a body without a single byte is empty in any encoding, though not every decoder accepts it
		if (!peeked.head.length) return peeked.body;

		const source = stream.Readable.fromWeb(peeked.body as import('node:stream/web').ReadableStream<Uint8Array>);
		const decoder = createDecoder(encoding, peeked.head[0]);
		// a decoder is done when the encoded data ends, even if more bytes follow, which it leaves unread
		decoder.once('end', () => source.destroy());
		// pipeline() applies backpressure, and tears both streams down when one fails or the reader goes away
		stream.pipeline(source, decoder, () => {});
		body = stream.Readable.toWeb(decoder) as ReadableStream<Uint8Array>;
	}
	return (await peek(body, 1)).body;
}

/**
 * Like `fetch()` and browsers, the decoders for gzip, deflate and br accept a body that ends early: what did arrive is
 * served. The one for zstd fails.
 */
function createDecoder(encoding: string, firstByte: number): stream.Duplex {
	const zlibOptions = { flush: constants.Z_SYNC_FLUSH, finishFlush: constants.Z_SYNC_FLUSH };
	switch (encoding) {
		case 'gzip':
		case 'x-gzip':
			return zlib.createGunzip(zlibOptions);
		case 'deflate':
			// HTTP's deflate is a zlib stream, but some servers send a raw deflate stream. `fetch()` and browsers tell the
			// two apart by the first byte, and so does this.
			return (firstByte & 0x0f) === 0x08 ? zlib.createInflate(zlibOptions) : zlib.createInflateRaw(zlibOptions);
		case 'br':
			return zlib.createBrotliDecompress({
				flush: constants.BROTLI_OPERATION_FLUSH,
				finishFlush: constants.BROTLI_OPERATION_FLUSH,
			});
		case 'zstd':
			return zlib.createZstdDecompress();
		default:
			throw new Error(`Unsupported content-encoding "${encoding}"`);
	}
}

/**
 * How long encoded output may wait for more input before it is flushed to the client, in milliseconds. The html
 * rewriter emits a few tiny chunks around every element it rewrites, and a flush after each of them makes the
 * response several times bigger. Flushing what has gathered every few milliseconds still streams, and costs nothing for
 * html that arrives at once, and a few percent for html that trickles in.
 */
const FLUSH_INTERVAL = 10;

/**
 * Creates the stream that encodes rewritten html on the way out, or undefined for an encoding that can't be produced
 * here.
 *
 * A compressor holds output back until it has enough input for a block, which would stall a streamed response. So
 * whatever was written is flushed to the client at most `FLUSH_INTERVAL` later.
 *
 * br uses a low, fast quality, because its default in node:zlib is the maximum (11), which is far too slow for a
 * live stream. The other encodings use their defaults.
 */
export function createEncoder(encoding: string): stream.Duplex | undefined {
	const encoder = createZlibEncoder(encoding);
	if (!encoder) return undefined;

	// The default for gzip and deflate is a full flush, which forgets the text so far, and so makes what follows bigger.
	const flushKind = encoding === 'br' || encoding === 'zstd' ? undefined : constants.Z_SYNC_FLUSH;
	let flushTimer: NodeJS.Timeout | undefined;
	const flushSoon = () => {
		flushTimer ??= setTimeout(() => {
			flushTimer = undefined;
			if (!encoder.writableEnded && !encoder.destroyed) encoder.flush(flushKind);
		}, FLUSH_INTERVAL);
	};

	const encoded = new stream.Transform({
		transform(chunk: Buffer, _encoding, callback) {
			encoder.write(chunk, callback);
			flushSoon();
		},
		flush(callback) {
			encoder.once('end', () => callback());
			encoder.end();
		},
		destroy(error, callback) {
			clearTimeout(flushTimer);
			encoder.destroy();
			callback(error);
		},
	});
	encoder.on('data', (chunk) => encoded.push(chunk));
	encoder.on('error', (error) => encoded.destroy(error));
	return encoded;
}

function createZlibEncoder(encoding: string) {
	switch (encoding) {
		case 'gzip':
		case 'x-gzip':
			return zlib.createGzip();
		case 'deflate':
			return zlib.createDeflate();
		case 'br':
			return zlib.createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
		case 'zstd':
			return zstdAvailable ? zlib.createZstdCompress() : undefined;
		default:
			return undefined;
	}
}
