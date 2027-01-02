/**
 * Content encoding (compression) in the gateway.
 *
 * On Node.js the gateway follows five rules:
 * 1. Pass through every response it doesn't rewrite, with its bytes and end-to-end headers untouched.
 * 2. Decode only the html it rewrites, as a stream, and send it on in the encoding it arrived in.
 * 3. Never narrow the client's Accept-Encoding for a response it passes through. For a response it knows it will
 *    rewrite, it asks only for encodings it can decode.
 * 4. Never send an encoding the client didn't accept.
 * 5. The shared core has no compression code: everything here is the Node.js middleware's doing.
 *
 * These tests talk to the gateway with a client that doesn't decode anything, so they see the bytes and the headers
 * that a browser would get.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import connect from 'connect';
import express from 'express';
import http from 'node:http';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { FragmentGateway, type FragmentConfig } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware, type NodeMiddlewareOptions } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

// node:zlib has zstd since Node.js 22.15
const zstdAvailable = typeof zlib.zstdCompressSync === 'function';
// Node.js fetch() decodes zstd since undici 7 (Node.js 24)
const fetchDecodesZstd = Number(process.versions.undici?.split('.')[0]) >= 7;
// Before that, cancelling the body of a fetched response leaves its connection open.
const cancelEndsFetch = fetchDecodesZstd;

/** The encodings the gateway can decode on this version of Node.js. */
const ENCODINGS = ['gzip', 'deflate', 'br', ...(zstdAvailable ? ['zstd'] : [])];
/** An encoding nobody can decode. */
const UNKNOWN = 'x-unknown';

const encoders: Record<string, (content: Buffer) => Buffer> = {
	gzip: zlib.gzipSync,
	deflate: zlib.deflateSync,
	br: zlib.brotliCompressSync,
	zstd: (content) => zlib.zstdCompressSync(content),
	// not text, and not something the html rewriter could find a tag in
	[UNKNOWN]: (content) => Buffer.from(content.map((byte) => byte ^ 0xff)),
};

const decoders: Record<string, (content: Buffer) => Buffer> = {
	gzip: zlib.gunzipSync,
	deflate: zlib.inflateSync,
	br: zlib.brotliDecompressSync,
	zstd: (content) => zlib.zstdDecompressSync(content),
	[UNKNOWN]: encoders[UNKNOWN],
};

const FRAGMENT_HTML = `<html><head><title>fragment</title></head><body><p>fragment content ${'x'.repeat(2000)}</p></body></html>`;
const REWRITTEN_FRAGMENT_HTML = FRAGMENT_HTML.replace(/(<\/?)(html|head|body)>/g, '$1wf-$2>');
const SCRIPT = `globalThis.asset = '${'z'.repeat(2000)}';`;
const JSON_DATA = JSON.stringify({ data: 'j'.repeat(2000), html: '<body>not html</body>' });
const SHELL_HTML = `<html><head><title>shell</title></head><body><h1>app shell ${'s'.repeat(2000)}</h1></body></html>`;

// A Request that was made from another one follows its signal through a weak reference (undici), so an abort can get
// lost once the garbage collector ran. Tests of a client that leaves run it, so that they don't pass by luck.
v8.setFlagsFromString('--expose-gc');
const collectGarbage = async () => {
	for (let i = 0; i < 2; i++) {
		vm.runInNewContext('gc')();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
};

/** What a browser sends. */
const ACCEPT_ALL = 'gzip, deflate, br, zstd';

const REQUEST_TYPES = {
	asset: { path: 'app.js', headers: { 'sec-fetch-dest': 'script' }, content: SCRIPT },
	data: { path: 'data.json', headers: { 'sec-fetch-dest': 'empty' }, content: JSON_DATA },
	'html data': { path: 'page', headers: { 'sec-fetch-dest': 'empty' }, content: FRAGMENT_HTML },
	'soft navigation': {
		path: 'page',
		headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' },
		content: REWRITTEN_FRAGMENT_HTML,
	},
	'pierced navigation': { path: 'page', headers: { 'sec-fetch-dest': 'document' }, content: REWRITTEN_FRAGMENT_HTML },
} as const;

/** The encoding a server that supports them all picks for a request. */
function negotiate(acceptEncoding: string | null | undefined): string | null {
	const accepted = (acceptEncoding ?? '')
		.split(',')
		.map((entry) => entry.trim().toLowerCase())
		.filter((entry) => entry && !/;\s*q=0(\.0*)?$/.test(entry))
		.map((entry) => entry.split(';')[0]);
	return ['zstd', 'br', 'gzip', 'deflate'].find((encoding) => accepted.includes(encoding)) ?? null;
}

/**
 * Something that answers requests for the gateway: a fragment's server, an app in the gateway's process, or the app
 * shell. It answers in the encoding it is set to, with headers that match the body.
 */
class Upstream {
	/** a fixed encoding, null for uncompressed, or 'negotiate' for the best one the request accepts */
	encoding: string | null = null;
	/** the requests it got */
	requests: { method: string; url: string; headers: Headers; body: Buffer }[] = [];

	constructor(private html: string) {}

	get lastRequest() {
		return this.requests.at(-1)!;
	}

	respond(method: string, url: string, headers: Headers, body: Buffer = Buffer.alloc(0)) {
		this.requests.push({ method, url, headers, body });
		const { pathname } = new URL(url, 'http://upstream');
		const [content, type] = pathname.endsWith('.js')
			? [SCRIPT, 'text/javascript']
			: pathname.endsWith('.json')
				? [JSON_DATA, 'application/json']
				: [this.html, 'text/html'];
		const encoding = this.encoding === 'negotiate' ? negotiate(headers.get('accept-encoding')) : this.encoding;
		const bytes = encoding ? encoders[encoding](Buffer.from(content)) : Buffer.from(content);
		const responseHeaders: Record<string, string> = {
			'content-type': type,
			'content-length': String(bytes.length),
			etag: '"v1"',
		};
		if (encoding) responseHeaders['content-encoding'] = encoding;
		return { status: 200, headers: responseHeaders, bytes };
	}

	/** The bytes it answers a request for this content with. */
	bytesOf(content: string) {
		return this.encoding && this.encoding !== 'negotiate'
			? encoders[this.encoding](Buffer.from(content))
			: Buffer.from(content);
	}
}

function toHeaders(rawHeaders: string[]): Headers {
	const headers = new Headers();
	for (let i = 0; i < rawHeaders.length; i += 2) headers.append(rawHeaders[i], rawHeaders[i + 1]);
	return headers;
}

async function readBody(message: http.IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of message) chunks.push(chunk);
	return Buffer.concat(chunks);
}

/** Listens on one address, since on all of them another program can already have the same port on `::1`. */
function listen(server: http.Server): Promise<string> {
	return new Promise((resolve) =>
		server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`)),
	);
}

interface ClientResponse {
	status: number;
	headers: http.IncomingHttpHeaders;
	/** the bytes as they came over the wire */
	body: Buffer;
	/** the body, decoded as its Content-Encoding says */
	text: string;
}

for (const environment of ['connect', 'express'] as const) {
	describe(`${environment} middleware: content encoding`, () => {
		/** the fragments' server, behind the URL endpoint and the function endpoints that call fetch() */
		const origin = new Upstream(FRAGMENT_HTML);
		/** an app in the gateway's process, behind a function endpoint */
		const inProcessApp = new Upstream(FRAGMENT_HTML);
		const appShell = new Upstream(SHELL_HTML);
		appShell.respond = function (...args) {
			return { ...Upstream.prototype.respond.apply(this, args), status: appShellStatus };
		};
		let appShellStatus = 200;
		/** takes over a request to the app shell when it returns true */
		let appShellOverride: ((req: http.IncomingMessage, res: http.ServerResponse) => boolean | void) | undefined;

		let originUrl: string;
		let gatewayUrl: string;
		const servers: http.Server[] = [];
		/** takes over a request to the origin when it returns true */
		let originOverride: ((req: http.IncomingMessage, res: http.ServerResponse) => boolean | void) | undefined;
		/** what the gateway's onEndpointFetchError returns for the "fallback" fragment */
		let fallbackResponse: () => Response | Promise<Response>;
		/** the function endpoint of the "custom" fragment */
		let customEndpoint: Extract<FragmentConfig['endpoint'], Function>;
		let consoleError: ReturnType<typeof vi.spyOn>;

		const originRequest = (request: Request) => {
			const { pathname, search } = new URL(request.url);
			return new Request(originUrl + pathname + search, request);
		};

		/** The ways to register a fragment's endpoint. */
		const ENDPOINTS: Record<string, () => FragmentConfig['endpoint']> = {
			// The hops are those of the diagram in specs/gateway-compression.md. Hop D: the gateway sends the request itself
			'URL endpoint': () => originUrl,
			// Also hop D: the function only says where the request goes, and the gateway sends it
			'function endpoint that returns an origin': () => () => originUrl,
			'function endpoint that returns a Request': () => (request) => originRequest(request),
			'function endpoint that returns a Request built from scratch': () => (request) =>
				new Request(originRequest(request).url, { method: request.method }),
			// Hop E: fetch() decodes the body, and keeps the headers of the encoded payload
			'function endpoint that wraps fetch()': () =>
				((request: Request) => fetch(originRequest(request))) as typeof fetch,
			// Hop E: a rebuilt response doesn't say that it came from fetch()
			'function endpoint that rebuilds a fetched response': () =>
				(async (request: Request) => {
					const response = await fetch(originRequest(request));
					return new Response(response.body, response);
				}) as typeof fetch,
			// Hop E: nothing decodes the app's response, and its headers match its body
			'in-process app as a function endpoint': () =>
				(async (request: Request) => {
					const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
					const { status, headers, bytes } = inProcessApp.respond(request.method, request.url, request.headers, body);
					return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), { status, headers });
				}) as typeof fetch,
		};
		const ENDPOINT_KINDS = Object.keys(ENDPOINTS);
		/** the endpoints whose requests the gateway sends itself, with the headers and body that it received */
		const SENT_BY_GATEWAY = [
			'URL endpoint',
			'function endpoint that returns an origin',
			'function endpoint that returns a Request',
		];
		/** the path prefix of the fragment with that kind of endpoint */
		const prefixOf = (endpointKind: string) => `/endpoint-${ENDPOINT_KINDS.indexOf(endpointKind)}`;
		/** the upstream that ends up answering a fragment's requests */
		const upstreamOf = (endpointKind: string) => (endpointKind.startsWith('in-process') ? inProcessApp : origin);

		async function startGateway(
			options: NodeMiddlewareOptions = {},
			front?: (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void,
		) {
			const gateway = new FragmentGateway();
			for (const endpointKind of ENDPOINT_KINDS) {
				gateway.registerFragment({
					fragmentId: `test.${prefixOf(endpointKind).slice(1)}`,
					routes: { navigations: [`${prefixOf(endpointKind)}/:_*`], assets: [`${prefixOf(endpointKind)}/:_*`] },
					endpoint: ENDPOINTS[endpointKind](),
				});
			}
			gateway.registerFragment({
				fragmentId: 'test.unpierced',
				piercing: false,
				routes: { navigations: ['/unpierced/:_*'], assets: ['/unpierced/:_*'] },
				endpoint: originUrl,
			});
			gateway.registerFragment({
				fragmentId: 'test.fallback',
				routes: { navigations: ['/fallback/:_*'], assets: ['/fallback/:_*'] },
				endpoint: (async () => {
					throw new Error('the fragment is down');
				}) as typeof fetch,
				onEndpointFetchError: async () => ({ response: await fallbackResponse() }),
			});
			gateway.registerFragment({
				fragmentId: 'test.own-error-page',
				routes: { navigations: ['/own-error-page/:_*'], assets: ['/own-error-page/:_*'] },
				endpoint: (request) => customEndpoint(request),
				onEndpointFetchError: (_request, response) => ({ response: response as Response }),
			});
			gateway.registerFragment({
				fragmentId: 'test.custom',
				routes: { navigations: ['/custom/:_*'], assets: ['/custom/:_*'] },
				endpoint: (request) => customEndpoint(request),
			});
			gateway.registerFragment({
				fragmentId: 'test.no-forwarding',
				routes: { navigations: ['/no-forwarding/:_*'], assets: ['/no-forwarding/:_*'] },
				// like a function that builds its own request, and so doesn't forward the gateway's Accept-Encoding
				endpoint: ((request: Request) => fetch(originUrl + new URL(request.url).pathname)) as typeof fetch,
			});

			const app = environment === 'connect' ? connect() : express();
			if (front) app.use(front);
			// some tests check the details of an error, which only development mode shows
			app.use(getNodeMiddleware(gateway, { mode: 'development', ...options }));
			// the app shell
			app.use(async (req: http.IncomingMessage, res: http.ServerResponse) => {
				if (appShellOverride?.(req, res)) return;
				const { status, headers, bytes } = appShell.respond(req.method!, req.url!, toHeaders(req.rawHeaders));
				res.writeHead(status, headers);
				res.end(bytes);
			});

			const server = http.createServer(app);
			servers.push(server);
			gatewayUrl = await listen(server);
		}

		/** Sends a request to the gateway, without decoding the response. */
		function send(
			path: string,
			headers: Record<string, string> = {},
			init: { method?: string; body?: Buffer } = {},
		): Promise<ClientResponse> {
			return new Promise((resolve, reject) => {
				const request = http.request(
					gatewayUrl + path,
					{ method: init.method, headers, agent: false },
					(res) =>
						void (async () => {
							try {
								const body = await readBody(res);
								const encoding = res.headers['content-encoding'];
								resolve({
									status: res.statusCode!,
									headers: res.headers,
									body,
									get text() {
										return (encoding && body.length ? decoders[encoding](body) : body).toString();
									},
								});
							} catch (error) {
								reject(error);
							}
						})(),
				);
				request.on('error', reject);
				request.end(init.body);
			});
		}

		const sendTo = (
			endpointKind: string,
			requestType: keyof typeof REQUEST_TYPES,
			headers: Record<string, string> = { 'accept-encoding': ACCEPT_ALL },
		) =>
			send(`${prefixOf(endpointKind)}/${REQUEST_TYPES[requestType].path}`, {
				...REQUEST_TYPES[requestType].headers,
				...headers,
			});

		beforeAll(() => {
			// the function endpoints call the real fetch(), not the mock that the other gateway tests use
			vi.stubGlobal('fetch', (fetch as unknown as { unpatchedFetch: typeof fetch }).unpatchedFetch);
		});

		afterAll(() => {
			vi.unstubAllGlobals();
		});

		beforeEach(async () => {
			const originServer = http.createServer(
				(req, res) =>
					void (async () => {
						if (originOverride?.(req, res)) return;
						const { status, headers, bytes } = origin.respond(
							req.method!,
							req.url!,
							toHeaders(req.rawHeaders),
							await readBody(req),
						);
						res.writeHead(status, headers);
						res.end(req.method === 'HEAD' ? undefined : bytes);
					})(),
			);
			servers.push(originServer);
			originUrl = await listen(originServer);
			await startGateway();
			consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		});

		afterEach(() => {
			for (const server of servers.splice(0)) {
				server.close();
				server.closeAllConnections();
			}
			for (const upstream of [origin, inProcessApp, appShell]) {
				upstream.encoding = null;
				upstream.requests = [];
			}
			appShellStatus = 200;
			originOverride = undefined;
			appShellOverride = undefined;
			consoleError.mockRestore();
		});

		describe('responses the gateway passes through', () => {
			for (const endpointKind of [
				...SENT_BY_GATEWAY,
				'function endpoint that returns a Request built from scratch',
				'in-process app as a function endpoint',
			]) {
				for (const encoding of [null, ...ENCODINGS, UNKNOWN]) {
					for (const requestType of ['asset', 'data', 'html data'] as const) {
						it(`should pass ${encoding ?? 'uncompressed'} ${requestType} from a fragment with a ${endpointKind} through byte for byte`, async () => {
							const upstream = upstreamOf(endpointKind);
							upstream.encoding = encoding;
							const acceptEncoding = `${ACCEPT_ALL}, ${UNKNOWN};q=0.5`;

							const response = await sendTo(endpointKind, requestType, { 'accept-encoding': acceptEncoding });

							expect(response.status).toBe(200);
							// the fragment was asked for exactly what the client accepts
							expect(upstream.lastRequest.headers.get('accept-encoding')).toBe(acceptEncoding);
							// and the client gets exactly what the fragment sent
							const bytes = upstream.bytesOf(REQUEST_TYPES[requestType].content);
							expect(response.body.equals(bytes)).toBe(true);
							expect(response.headers['content-encoding']).toBe(encoding ?? undefined);
							expect(response.headers['content-length']).toBe(String(bytes.length));
							expect(response.headers.etag).toBe('"v1"');
							expect(response.headers.vary ?? '').not.toContain('Accept-Encoding');
						});
					}
				}
			}

			for (const endpointKind of [
				'function endpoint that wraps fetch()',
				'function endpoint that rebuilds a fetched response',
			]) {
				for (const encoding of [...ENCODINGS, UNKNOWN]) {
					// br has no signature to tell an encoded body from a decoded one, and a rebuilt response doesn't say that it
					// came from fetch(): the documented gap, see the test below
					if (encoding === 'br' && endpointKind.includes('rebuilds')) continue;

					for (const requestType of ['asset', 'data', 'html data'] as const) {
						it(`should serve ${encoding} ${requestType} from a fragment with a ${endpointKind} with headers that match its body`, async () => {
							origin.encoding = encoding;

							const response = await sendTo(endpointKind, requestType);

							expect(response.status).toBe(200);
							expect(origin.lastRequest.headers.get('accept-encoding')).toBe(ACCEPT_ALL);
							expect(response.text).toBe(REQUEST_TYPES[requestType].content);

							const fetchDecoded = encoding !== UNKNOWN && (encoding !== 'zstd' || fetchDecodesZstd);
							if (fetchDecoded) {
								// fetch() decoded the body, so the stale headers of the encoded payload are gone
								expect(response.headers['content-encoding']).toBeUndefined();
								expect(response.headers['content-length']).toBeUndefined();
								expect(response.headers.etag).toBe('W/"v1"');
							} else {
								// fetch() left the body alone, so it is passed through
								expect(response.headers['content-encoding']).toBe(encoding);
								expect(response.headers['content-length']).toBe(String(response.body.length));
								expect(response.headers.etag).toBe('"v1"');
							}
						});
					}
				}
			}

			it(`can't tell that a rebuilt br response was decoded by fetch(): the function has to drop the stale headers itself`, async () => {
				origin.encoding = 'br';

				// the client gets a decoded body with the headers of the encoded one, Content-Length included
				await expect(sendTo('function endpoint that rebuilds a fetched response', 'asset')).rejects.toThrow(
					'Parse Error',
				);
			});

			it(`should not send Accept-Encoding to a fragment when the client sent none`, async () => {
				await sendTo('URL endpoint', 'asset', {});

				expect(origin.lastRequest.headers.has('accept-encoding')).toBe(false);
			});

			it(`should pass Accept-Encoding: zstd to a fragment as it is in development mode`, async () => {
				await sendTo('URL endpoint', 'asset', { 'accept-encoding': 'zstd' });

				expect(origin.lastRequest.headers.get('accept-encoding')).toBe('zstd');
			});

			for (const [requestType, sent] of [
				['asset', 'br, gzip;q=0.5, dcz'],
				// html that the gateway rewrites: without what it can't decode
				['soft navigation', 'br, gzip;q=0.5'],
			] as const) {
				for (const own of ['x-own', null]) {
					it(`should ask for what the client accepts for a returned Request that ${own ? 'has its own' : 'has no'} Accept-Encoding: ${requestType}`, async () => {
						let received: string | null = null;
						customEndpoint = (request) => {
							received = request.headers.get('accept-encoding');
							const ownRequest = originRequest(request);
							if (own) ownRequest.headers.set('accept-encoding', own);
							else ownRequest.headers.delete('accept-encoding');
							return ownRequest;
						};

						await send(`/custom/${REQUEST_TYPES[requestType].path}`, {
							...REQUEST_TYPES[requestType].headers,
							'accept-encoding': 'br, gzip;q=0.5, dcz',
						});

						expect(received).toBe(sent);
						// the client gets the response as it is, or the gateway decodes it, so the function has no say in it
						expect(origin.lastRequest.headers.get('accept-encoding')).toBe(sent);
					});
				}
			}

			it(`should not send a returned Request's own Accept-Encoding when the client sent none`, async () => {
				customEndpoint = (request) => new Request(originRequest(request), { headers: { 'accept-encoding': 'gzip' } });

				await send('/custom/app.js', { 'sec-fetch-dest': 'script' });

				expect(origin.lastRequest.headers.has('accept-encoding')).toBe(false);
			});

			it(`should pass an app shell that isn't pierced through byte for byte`, async () => {
				appShell.encoding = UNKNOWN;
				const acceptEncoding = `${ACCEPT_ALL}, ${UNKNOWN}`;

				const response = await send('/unpierced/page', {
					'sec-fetch-dest': 'document',
					'accept-encoding': acceptEncoding,
				});

				expect(response.status).toBe(200);
				expect(appShell.lastRequest.headers.get('accept-encoding')).toBe(acceptEncoding);
				expect(response.headers['content-encoding']).toBe(UNKNOWN);
				expect(response.body.equals(appShell.bytesOf(SHELL_HTML))).toBe(true);
				expect(response.headers.etag).toBe('"v1"');
			});

			describe('without a full body', () => {
				for (const endpointKind of ENDPOINT_KINDS) {
					for (const requestType of ['asset', 'soft navigation'] as const) {
						it(`should keep the encoding headers of a HEAD response to ${requestType} from a fragment with a ${endpointKind}`, async () => {
							upstreamOf(endpointKind).encoding = 'gzip';

							const { path, headers } = REQUEST_TYPES[requestType];
							const response = await send(
								`${prefixOf(endpointKind)}/${path}`,
								{ ...headers, 'accept-encoding': ACCEPT_ALL },
								{ method: 'HEAD' },
							);

							expect(response.status).toBe(200);
							expect(response.body.length).toBe(0);
							expect(response.headers['content-encoding']).toBe('gzip');
							// the headers are those of a GET, whose html the gateway rewrites for a soft navigation
							expect(response.headers.etag).toBe(requestType === 'asset' ? '"v1"' : 'W/"v1"');
						});
					}
				}

				it(`should keep the encoding headers of a 304 response`, async () => {
					originOverride = (_req, res) => {
						res.writeHead(304, { 'content-encoding': 'gzip', etag: '"v1"' }).end();
						return true;
					};

					const response = await sendTo('URL endpoint', 'asset', { 'if-none-match': '"v1"' });

					expect(response.status).toBe(304);
					expect(response.headers['content-encoding']).toBe('gzip');
					expect(response.headers.etag).toBe('"v1"');
				});

				for (const endpointKind of ['URL endpoint', 'function endpoint']) {
					it(`should pass a range of an encoded body from a fragment with a ${endpointKind} through`, async () => {
						const bytes = zlib.gzipSync(SCRIPT);
						// from the middle of the gzip stream: these bytes can't be decoded, and don't start with a signature
						const range = bytes.subarray(10, 30);
						const headers = {
							'content-type': 'text/javascript',
							'content-encoding': 'gzip',
							'content-range': `bytes 10-29/${bytes.length}`,
							'content-length': String(range.length),
							etag: '"v1"',
						};
						originOverride = (_req, res) => {
							res.writeHead(206, headers).end(range);
							return true;
						};
						customEndpoint = () => new Response(new Uint8Array(range), { status: 206, headers });

						const response = await send(
							`${endpointKind === 'URL endpoint' ? prefixOf(endpointKind) : '/custom'}/app.js`,
							{
								'sec-fetch-dest': 'script',
								range: 'bytes=10-29',
								'accept-encoding': ACCEPT_ALL,
							},
						);

						expect(response.status).toBe(206);
						expect(response.headers['content-encoding']).toBe('gzip');
						expect(response.headers['content-range']).toBe(`bytes 10-29/${bytes.length}`);
						expect(response.headers['content-length']).toBe(String(range.length));
						expect(response.headers.etag).toBe('"v1"');
						expect(response.body.equals(range)).toBe(true);
					});
				}
			});

			describe('request bodies', () => {
				for (const endpointKind of [...SENT_BY_GATEWAY, 'in-process app as a function endpoint']) {
					it(`should send an encoded request body to a fragment with a ${endpointKind} as it is`, async () => {
						const body = zlib.gzipSync(JSON_DATA);

						const response = await send(
							`${prefixOf(endpointKind)}/data.json`,
							{
								'sec-fetch-dest': 'empty',
								'content-type': 'application/json',
								'content-encoding': 'gzip',
								'content-length': String(body.length),
							},
							{ method: 'POST', body },
						);

						expect(response.status).toBe(200);
						const { lastRequest } = upstreamOf(endpointKind);
						expect(lastRequest.method).toBe('POST');
						expect(lastRequest.headers.get('content-encoding')).toBe('gzip');
						expect(lastRequest.headers.get('content-length')).toBe(String(body.length));
						expect(lastRequest.body.equals(body)).toBe(true);
					});
				}
			});
		});

		describe('html the gateway rewrites', () => {
			for (const endpointKind of ENDPOINT_KINDS) {
				for (const encoding of [null, ...ENCODINGS]) {
					// the documented gap, see the test in "failures"
					if (encoding === 'br' && endpointKind.includes('rebuilds')) continue;

					it(`should rewrite ${encoding ?? 'uncompressed'} html from a fragment with a ${endpointKind} for a soft navigation, and send it ${encoding ? `in ${encoding} again` : 'uncompressed'}`, async () => {
						upstreamOf(endpointKind).encoding = encoding;

						const response = await sendTo(endpointKind, 'soft navigation');

						expect(response.status).toBe(200);
						expect(response.headers['content-encoding']).toBe(encoding ?? undefined);
						expect(response.text).toBe(REWRITTEN_FRAGMENT_HTML);
						// the headers describe the rewritten body
						expect(response.headers['content-length']).toBeUndefined();
						if (encoding) expect(response.headers.etag).toBe('W/"v1"');
						// what the fragment was asked for depends on what the client accepts
						expect(response.headers.vary).toContain('Accept-Encoding');
						expect(response.headers['x-wf-decoded-encoding']).toBeUndefined();
					});

					it(`should pierce ${encoding ?? 'uncompressed'} html from a fragment with a ${endpointKind} into the app shell`, async () => {
						upstreamOf(endpointKind).encoding = encoding;

						const response = await sendTo(endpointKind, 'pierced navigation');

						expect(response.status).toBe(200);
						// the page takes the app shell's encoding, and this app shell doesn't compress
						expect(response.headers['content-encoding']).toBeUndefined();
						const html = response.body.toString();
						expect(html).toContain('<h1>app shell');
						expect(html).toContain(`<wf-document>${REWRITTEN_FRAGMENT_HTML}</wf-document>`);
						expect(response.headers['x-wf-decoded-encoding']).toBeUndefined();
					});
				}
			}

			describe('the app shell', () => {
				for (const encoding of ENCODINGS) {
					it(`should pierce a fragment into a ${encoding} app shell, and send the page in ${encoding} again`, async () => {
						// like an app with compression middleware mounted after the gateway
						appShell.encoding = encoding;
						origin.encoding = 'gzip';

						const response = await sendTo('URL endpoint', 'pierced navigation');

						expect(response.status).toBe(200);
						expect(response.headers['content-encoding']).toBe(encoding);
						expect(response.headers['content-length']).toBeUndefined();
						expect(response.headers.vary).toContain('Accept-Encoding');
						expect(response.text).toContain('<h1>app shell');
						expect(response.text).toContain(`<wf-document>${REWRITTEN_FRAGMENT_HTML}</wf-document>`);
						expect(response.headers['x-wf-decoded-encoding']).toBeUndefined();
					});
				}

				it(`should ask the app shell only for encodings the gateway can decode when it pierces`, async () => {
					appShell.encoding = 'negotiate';

					const response = await sendTo('URL endpoint', 'pierced navigation', {
						'accept-encoding': `${UNKNOWN}, br;q=0.9, gzip;q=0.8`,
					});

					expect(appShell.lastRequest.headers.get('accept-encoding')).toBe('br;q=0.9, gzip;q=0.8');
					expect(response.headers['content-encoding']).toBe('br');
					expect(response.text).toContain(`<wf-document>${REWRITTEN_FRAGMENT_HTML}</wf-document>`);
				});

				it(`should fail a pierced navigation with a 502 and a logged error when the app shell answers in an encoding the gateway can't decode`, async () => {
					// an app shell that ignores Accept-Encoding
					appShell.encoding = UNKNOWN;

					const response = await sendTo('URL endpoint', 'pierced navigation');

					expect(response.status).toBe(502);
					expect(response.headers['content-encoding']).toBeUndefined();
					expect(response.body.toString()).toBe('WF Gateway: Bad Gateway');
					expect(consoleError).toHaveBeenCalledOnce();
					expect(consoleError.mock.calls[0][0]).toContain(`the gateway can't decode content-encoding "${UNKNOWN}"`);
				});

				for (const [description, status, headers] of [
					['a redirect', 302, { location: '/login', 'content-type': 'text/html' }],
					['a pdf', 200, { 'content-type': 'application/pdf' }],
					['a not found page', 404, { 'content-type': 'text/html' }],
				] as const) {
					it(`should pass ${description} that the app shell answers a pierced navigation with through, in any encoding`, async () => {
						const body = encoders[UNKNOWN](Buffer.from('not decodable'));
						appShellOverride = (_req, res) => {
							const encoded = { 'content-encoding': UNKNOWN, 'content-length': body.length, etag: '"v1"' };
							res.writeHead(status, { ...headers, ...encoded }).end(body);
							return true;
						};

						const response = await sendTo('URL endpoint', 'pierced navigation');

						expect(response.status).toBe(status);
						expect(response.headers['content-encoding']).toBe(UNKNOWN);
						expect(response.headers['content-length']).toBe(String(body.length));
						expect(response.headers.etag).toBe('"v1"');
						expect(response.body).toEqual(body);
					});
				}

				it(`should answer a HEAD request for a pierced page with the headers of the page, and no body`, async () => {
					appShell.encoding = 'gzip';

					const response = await send(
						`${prefixOf('URL endpoint')}/page`,
						{ 'sec-fetch-dest': 'document', 'accept-encoding': ACCEPT_ALL },
						{ method: 'HEAD' },
					);

					expect(response.status).toBe(200);
					expect(response.headers['content-encoding']).toBe('gzip');
					expect(response.body.length).toBe(0);
				});

				it(`should keep each Set-Cookie header of the app shell`, async () => {
					appShellOverride = (_req, res) => {
						res.setHeader('set-cookie', ['a=1; Expires=Thu, 01 Jan 2037 00:00:00 GMT', 'b=2']);
						res.writeHead(200, { 'content-type': 'text/html' }).end(SHELL_HTML);
						return true;
					};

					const response = await sendTo('URL endpoint', 'pierced navigation');

					expect(response.headers['set-cookie']).toEqual(['a=1; Expires=Thu, 01 Jan 2037 00:00:00 GMT', 'b=2']);
				});

				it(`should serve an app shell error to a pierced navigation in the encoding it came in`, async () => {
					appShell.encoding = 'gzip';
					appShellStatus = 500;

					const response = await sendTo('URL endpoint', 'pierced navigation');

					expect(response.status).toBe(500);
					expect(response.headers['content-encoding']).toBe('gzip');
					expect(response.text).toBe(SHELL_HTML);
				});

				it(`should let middleware in front of the gateway see the Accept-Encoding that the client sent`, async () => {
					for (const server of servers.splice(1)) server.close();
					// like compression middleware: it looks at the request once the response is about to be sent
					let seenInFront: string | undefined;
					await startGateway({}, (req, res, next) => {
						const writeHead = res.writeHead.bind(res) as (...args: any[]) => http.ServerResponse;
						res.writeHead = function (...args: any[]) {
							seenInFront = req.headers['accept-encoding'];
							expect(req.rawHeaders[req.rawHeaders.findIndex((name) => name === 'accept-encoding') + 1]).toBe(
								seenInFront,
							);
							return writeHead(...args);
						} as typeof res.writeHead;
						next();
					});
					const acceptEncoding = `${UNKNOWN}, gzip`;

					const response = await sendTo('URL endpoint', 'pierced navigation', { 'accept-encoding': acceptEncoding });

					expect(response.status).toBe(200);
					expect(appShell.lastRequest.headers.get('accept-encoding')).toBe('gzip');
					expect(seenInFront).toBe(acceptEncoding);
				});
			});

			describe('the Accept-Encoding of a request whose response the gateway rewrites', () => {
				for (const [description, acceptEncoding, expected] of [
					['keep the encodings the gateway can decode', ACCEPT_ALL, zstdAvailable ? ACCEPT_ALL : 'gzip, deflate, br'],
					[
						'drop the encodings it can not decode, and keep the q-values',
						`br;q=1.0, ${UNKNOWN};q=0.9, gzip;q=0.5, identity;q=0.1`,
						'br;q=1.0, gzip;q=0.5, identity;q=0.1',
					],
					['replace * with the decodable encodings the client did not name', 'gzip, *;q=0.3', `gzip, ${ENCODINGS.slice(1).join(';q=0.3, ')};q=0.3`], // prettier-ignore
					['send no Accept-Encoding when the client sent none', undefined, null],
					['ask for uncompressed html when the client accepts no decodable encoding', UNKNOWN, 'identity'],
					['keep identity;q=0', 'gzip, identity;q=0', 'gzip, identity;q=0'],
				] as const) {
					for (const endpointKind of [...SENT_BY_GATEWAY, 'in-process app as a function endpoint']) {
						it(`should ${description} for a fragment with a ${endpointKind}`, async () => {
							const upstream = upstreamOf(endpointKind);
							upstream.encoding = 'negotiate';

							const response = await sendTo(
								endpointKind,
								'soft navigation',
								acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding },
							);

							expect(upstream.lastRequest.headers.get('accept-encoding')).toBe(expected);
							expect(response.status).toBe(200);
							// the client gets the encoding that the fragment picked from that list, and never another one
							expect(response.headers['content-encoding']).toBe(negotiate(expected) ?? undefined);
							expect(response.text).toBe(REWRITTEN_FRAGMENT_HTML);
						});
					}
				}
			});

			describe('recompression', () => {
				it(`should send rewritten html uncompressed with recompressHtml: false`, async () => {
					for (const server of servers.splice(1)) server.close();
					await startGateway({ recompressHtml: false });
					origin.encoding = 'gzip';
					appShell.encoding = 'br';

					const softNavigation = await sendTo('URL endpoint', 'soft navigation');
					const piercedNavigation = await sendTo('URL endpoint', 'pierced navigation');

					for (const response of [softNavigation, piercedNavigation]) {
						expect(response.status).toBe(200);
						expect(response.headers['content-encoding']).toBeUndefined();
						expect(response.headers['content-length']).toBeUndefined();
						expect(response.headers.vary).toContain('Accept-Encoding');
						expect(response.headers['x-wf-decoded-encoding']).toBeUndefined();
					}
					expect(softNavigation.body.toString()).toBe(REWRITTEN_FRAGMENT_HTML);
					expect(piercedNavigation.body.toString()).toContain(`<wf-document>${REWRITTEN_FRAGMENT_HTML}</wf-document>`);
				});

				it(`should not encode html from a function that wraps fetch() in an encoding the client didn't accept`, async () => {
					// fetch() asks for gzip by itself when the function doesn't forward the gateway's Accept-Encoding
					origin.encoding = 'negotiate';

					const accepted = await send('/no-forwarding/page', {
						...REQUEST_TYPES['soft navigation'].headers,
						'accept-encoding': 'br, gzip',
					});
					const notAccepted = await send('/no-forwarding/page', {
						...REQUEST_TYPES['soft navigation'].headers,
						'accept-encoding': 'br',
					});

					expect(accepted.headers['content-encoding']).toBe('gzip');
					expect(accepted.text).toBe(REWRITTEN_FRAGMENT_HTML);
					expect(notAccepted.headers['content-encoding']).toBeUndefined();
					expect(notAccepted.body.toString()).toBe(REWRITTEN_FRAGMENT_HTML);
				});

				it(`should ignore the gateway's internal header when an upstream sends it`, async () => {
					originOverride = (_req, res) => {
						res.writeHead(200, { 'content-type': 'text/html', 'x-wf-decoded-encoding': 'gzip' }).end(FRAGMENT_HTML);
						return true;
					};

					for (const requestType of ['soft navigation', 'html data'] as const) {
						const response = await sendTo('URL endpoint', requestType);

						expect(response.headers['x-wf-decoded-encoding']).toBeUndefined();
						expect(response.headers['content-encoding']).toBeUndefined();
						expect(response.body.toString()).toBe(REQUEST_TYPES[requestType].content);
					}
				});

				for (const encoding of ENCODINGS) {
					it(`should stream ${encoding} html chunk by chunk while it decodes, rewrites and encodes it`, async () => {
						const encoder = {
							gzip: () => zlib.createGzip(),
							deflate: () => zlib.createDeflate(),
							br: () => zlib.createBrotliCompress(),
							zstd: () => zlib.createZstdCompress(),
						}[encoding]!();
						const decoder = {
							gzip: () => zlib.createGunzip(),
							deflate: () => zlib.createInflate(),
							br: () => zlib.createBrotliDecompress(),
							zstd: () => zlib.createZstdDecompress(),
						}[encoding]!();

						let sendSecondChunk!: () => void;
						let secondChunkSent = false;
						originOverride = (_req, res) => {
							res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding });
							encoder.pipe(res);
							encoder.write('<body><p>first chunk</p>');
							encoder.flush();
							sendSecondChunk = () => {
								secondChunkSent = true;
								encoder.end('<p>second chunk</p></body>');
							};
							return true;
						};

						const received: string[] = [];
						await new Promise<void>((resolve, reject) => {
							http
								.get(
									`${gatewayUrl}${prefixOf('URL endpoint')}/page`,
									{
										headers: { ...REQUEST_TYPES['soft navigation'].headers, 'accept-encoding': encoding },
										agent: false,
									},
									(res) => {
										expect(res.headers['content-encoding']).toBe(encoding);
										res.pipe(decoder);
										decoder.on('data', (chunk) => {
											received.push(`${chunk}`);
											// the first chunk reached the client before the fragment sent the second one
											if (received.join('') === '<wf-body><p>first chunk</p>') {
												expect(secondChunkSent).toBe(false);
												sendSecondChunk();
											}
										});
										decoder.on('end', resolve);
										decoder.on('error', reject);
									},
								)
								.on('error', reject);
						});

						expect(secondChunkSent).toBe(true);
						expect(received.join('')).toBe('<wf-body><p>first chunk</p><p>second chunk</p></wf-body>');
					});
				}
			});

			describe('failures', () => {
				it(`should serve the fragment's error fallback when the fragment answers a soft navigation in an encoding the gateway can't decode`, async () => {
					// a fragment that ignores Accept-Encoding
					origin.encoding = UNKNOWN;

					const response = await sendTo('URL endpoint', 'soft navigation');

					expect(response.status).toBe(500);
					expect(response.text).toContain('Failed to fetch fragment!');
					expect(response.text).toContain(`the gateway can&#39;t decode content-encoding &#34;${UNKNOWN}&#34;`);
				});

				it(`should pierce the fragment's error fallback when the fragment answers in an encoding the gateway can't decode`, async () => {
					inProcessApp.encoding = UNKNOWN;

					const response = await sendTo('in-process app as a function endpoint', 'pierced navigation');

					expect(response.status).toBe(200);
					expect(response.text).toContain('<h1>app shell');
					expect(response.text).toContain('Failed to fetch fragment!');
					expect(response.text).toContain(`the gateway can&#39;t decode content-encoding &#34;${UNKNOWN}&#34;`);
					expect(response.text).not.toContain('fragment content');
				});

				it(`should serve the fragment's error fallback when the encoded html is malformed from the start`, async () => {
					originOverride = (_req, res) => {
						// starts with a gzip header, but what follows isn't gzip
						res
							.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
							.end(Buffer.concat([zlib.gzipSync('').subarray(0, 10), Buffer.from('this is not gzip'.repeat(10))]));
						return true;
					};

					const response = await sendTo('URL endpoint', 'pierced navigation');

					expect(response.status).toBe(200);
					expect(response.text).toContain('Failed to fetch fragment!');
					expect(response.text).toContain(`decode content-encoding &#34;gzip&#34;: `);

					// the gateway survived the malformed body and keeps serving requests
					originOverride = undefined;
					expect((await sendTo('URL endpoint', 'soft navigation')).text).toBe(REWRITTEN_FRAGMENT_HTML);
				});

				it(`should serve the fragment's error fallback when the fragment answers with a part of the html`, async () => {
					let requestHeaders: http.IncomingHttpHeaders = {};
					originOverride = (req, res) => {
						requestHeaders = req.headers;
						res.writeHead(206, { 'content-type': 'text/html', 'content-range': 'bytes 0-4/100' }).end('<p>fr');
						return true;
					};

					const response = await sendTo('URL endpoint', 'soft navigation', { range: 'bytes=0-4', 'if-range': '"v1"' });

					// the gateway doesn't ask for a part, because it can't rewrite one
					expect(requestHeaders.range).toBeUndefined();
					expect(requestHeaders['if-range']).toBeUndefined();
					expect(response.status).toBe(500);
					expect(response.text).toContain('206 Partial Content');
				});

				it(`should log why a fragment couldn't be fetched`, async () => {
					await sendTo('URL endpoint', 'soft navigation'); // a fragment that works isn't logged
					expect(consoleError).not.toHaveBeenCalled();

					origin.encoding = UNKNOWN;
					await sendTo('URL endpoint', 'soft navigation');

					expect(consoleError).toHaveBeenCalledOnce();
					const [message, error] = consoleError.mock.calls[0];
					expect(message).toContain(
						`couldn't fetch fragment "test.endpoint-0" for GET ${prefixOf('URL endpoint')}/page`,
					);
					expect(String(error)).toContain(`the gateway can't decode content-encoding "${UNKNOWN}"`);
				});

				describe('that must not affect other requests', () => {
					const uncaught: unknown[] = [];
					const onUncaught = (error: unknown) => uncaught.push(error);

					beforeEach(() => {
						uncaught.length = 0;
						process.on('unhandledRejection', onUncaught);
						process.on('uncaughtException', onUncaught);
					});

					afterEach(() => {
						process.off('unhandledRejection', onUncaught);
						process.off('uncaughtException', onUncaught);
					});

					/** The number of connections that the fragment's server has open. */
					const openConnections = (server: http.Server) =>
						new Promise<number>((resolve, reject) =>
							server.getConnections((error, count) => (error ? reject(error) : resolve(count))),
						);

					for (const failure of ['refuses the connection', 'answers with html that cannot be decoded']) {
						it(`should survive a fragment that ${failure} while the app shell is still busy`, async () => {
							if (failure === 'refuses the connection') {
								originOverride = (req) => Boolean(req.socket.destroy());
							} else {
								origin.encoding = UNKNOWN;
							}
							appShellOverride = (_req, res) => {
								setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end(SHELL_HTML), 150);
								return true;
							};

							const response = await sendTo('URL endpoint', 'pierced navigation');

							expect(uncaught).toEqual([]);
							expect(response.status).toBe(200);
							expect(response.text).toContain('Failed to fetch fragment!');
						});
					}

					it(`should use the default fallback when the onEndpointFetchError response can't be decoded`, async () => {
						fallbackResponse = () =>
							new Response('not encoded like that', {
								headers: { 'content-type': 'text/html', 'content-encoding': UNKNOWN },
							});

						const response = await send('/fallback/page', {
							...REQUEST_TYPES['soft navigation'].headers,
							'accept-encoding': ACCEPT_ALL,
						});

						expect(uncaught).toEqual([]);
						expect(response.status).toBe(500);
						expect(response.text).toContain('Failed to fetch fragment!');
						expect(consoleError.mock.calls.flat().join(' ')).toContain(
							`can't use the onEndpointFetchError response of fragment "test.fallback"`,
						);
					});

					for (const endpointKind of ENDPOINT_KINDS) {
						if (endpointKind.startsWith('in-process')) continue;
						// the response of a function's own fetch() can only be cancelled
						if (!cancelEndsFetch && /wraps|rebuilds/.test(endpointKind)) continue;
						it(`should release the connection to a fragment with a ${endpointKind} when the client leaves before the app shell answers`, async () => {
							const originServer = servers[0];
							let fragmentAnswered!: () => void;
							const fragmentAnswering = new Promise<void>((resolve) => (fragmentAnswered = resolve));
							originOverride = (_req, res) => {
								// more than the buffers along the way hold, so an unread response keeps its connection busy
								res.writeHead(200, { 'content-type': 'text/html' }).end('x'.repeat(4 * 1024 * 1024));
								fragmentAnswered();
								return true;
							};
							let answerFromAppShell!: () => void;
							appShellOverride = (_req, res) => {
								answerFromAppShell = () => res.writeHead(200, { 'content-type': 'text/html' }).end(SHELL_HTML);
								return true;
							};

							const request = http.get(gatewayUrl + `${prefixOf(endpointKind)}/page`, {
								headers: { 'sec-fetch-dest': 'document' },
								agent: false,
							});
							request.on('error', () => {});
							await fragmentAnswering;
							expect(await openConnections(originServer)).toBe(1);
							await collectGarbage();

							request.destroy();

							await vi.waitFor(async () => expect(await openConnections(originServer)).toBe(0), { timeout: 2000 });
							// a client that leaves is routine: nothing is logged, and a late app shell does no harm
							answerFromAppShell();
							await new Promise((resolve) => setTimeout(resolve, 50));
							expect(consoleError).not.toHaveBeenCalled();
							expect(uncaught).toEqual([]);
						});
					}

					for (const endpointKind of [...SENT_BY_GATEWAY, 'function endpoint that wraps fetch()']) {
						for (const [requestType, { headers }] of Object.entries(REQUEST_TYPES)) {
							for (const encoding of ['identity', 'gzip']) {
								it(`should not log an error when the client leaves in the middle of a response: ${requestType}, ${endpointKind}, ${encoding}`, async () => {
									let originClosed = false;
									originOverride = (_req, res) => {
										res.on('close', () => (originClosed = true));
										res.writeHead(200, {
											'content-type': 'text/html',
											...(encoding === 'gzip' && { 'content-encoding': encoding }),
										});
										const body = encoding === 'gzip' ? zlib.createGzip() : new PassThrough();
										body.pipe(res);
										// the rest never arrives
										body.write('<html><body><p>first part</p>');
										if (body instanceof zlib.Gzip) body.flush();
										return true;
									};

									const request = http.get(`${gatewayUrl}${prefixOf(endpointKind)}/page`, {
										headers: { ...headers, 'accept-encoding': encoding },
										agent: false,
									});
									request.on('error', () => {});
									await new Promise<void>((resolve) =>
										request.on('response', (response) => {
											response.on('error', () => {});
											response.once('data', () => resolve());
										}),
									);
									// let the gateway start to wait for the rest
									await new Promise((resolve) => setTimeout(resolve, 30));
									await collectGarbage();
									request.destroy();

									await vi.waitFor(() => expect(originClosed).toBe(true), { timeout: 2000 });
									await new Promise((resolve) => setTimeout(resolve, 30));
									expect(consoleError.mock.calls).toEqual([]);
									expect(uncaught).toEqual([]);
								});
							}
						}
					}

					for (const [form, build] of [
						['built from the received one', (request: Request) => originRequest(request)],
						['built in two steps', (request: Request) => new Request(originRequest(request), { headers: { a: 'b' } })],
						['built from scratch', (request: Request) => new Request(originRequest(request).url)],
					] as const) {
						it(`should abort a returned Request that was ${form} when the client leaves before the fragment answers`, async () => {
							let originClosed = false;
							let requestArrived!: () => void;
							const requestArriving = new Promise<void>((resolve) => (requestArrived = resolve));
							originOverride = (_req, res) => {
								// never answers
								res.on('close', () => (originClosed = true));
								requestArrived();
								return true;
							};
							customEndpoint = build;

							const request = http.get(`${gatewayUrl}/custom/app.js`, {
								headers: { 'sec-fetch-dest': 'script' },
								agent: false,
							});
							request.on('error', () => {});
							await requestArriving;
							await collectGarbage();
							request.destroy();

							await vi.waitFor(() => expect(originClosed).toBe(true), { timeout: 2000 });
							expect(consoleError).not.toHaveBeenCalled();
							expect(uncaught).toEqual([]);
						});
					}

					for (const [requestType, { path, headers }] of Object.entries(REQUEST_TYPES)) {
						it(`should tell an endpoint function that the client left through the signal of its request: ${requestType}`, async () => {
							let stopped = false;
							let functionReturned!: () => void;
							const functionReturning = new Promise<void>((resolve) => (functionReturned = resolve));
							customEndpoint = (request) => {
								request.signal.addEventListener('abort', () => (stopped = true));
								functionReturned();
								return new Response(new ReadableStream(), { headers: { 'content-type': 'text/html' } });
							};

							const request = http.get(`${gatewayUrl}/custom/${path}`, { headers, agent: false });
							request.on('error', () => {});
							await functionReturning;
							await collectGarbage();
							request.destroy();

							await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 2000 });
						});

						for (const encoding of [null, 'gzip', 'br']) {
							for (const quietAfter of ['its headers', 'its first byte', 'its first bytes']) {
								it(`should cancel a function's response that goes quiet after ${quietAfter} when the client leaves: ${requestType}, ${encoding}`, async () => {
									let cancelled = false;
									let functionReturned!: () => void;
									const functionReturning = new Promise<void>((resolve) => (functionReturned = resolve));
									customEndpoint = () => {
										functionReturned();
										const body = new ReadableStream({
											start(controller) {
												if (quietAfter === 'its headers') return;
												const bytes = Buffer.from('<html><body><p>first');
												const sent = new Uint8Array(encoding ? encoders[encoding](bytes) : bytes);
												controller.enqueue(quietAfter === 'its first byte' ? sent.slice(0, 1) : sent);
											},
											cancel: () => void (cancelled = true),
										});
										const headers: Record<string, string> = { 'content-type': 'text/html' };
										if (encoding) headers['content-encoding'] = encoding;
										return new Response(body, { headers });
									};

									const request = http.get(`${gatewayUrl}/custom/${path}`, { headers, agent: false });
									request.on('error', () => {});
									await functionReturning;
									// long enough for the gateway to be waiting for more of the body
									await new Promise((resolve) => setTimeout(resolve, 50));
									expect(cancelled).toBe(false);
									request.destroy();

									await vi.waitFor(() => expect(cancelled).toBe(true), { timeout: 2000 });
									expect(consoleError).not.toHaveBeenCalled();
								});
							}
						}

						it(`should release the requests that it made from the client's request once the response is sent: ${requestType}`, async () => {
							const requests: WeakRef<Request>[] = [];
							customEndpoint = (request) => {
								requests.push(new WeakRef(request));
								return originRequest(request);
							};

							for (let i = 0; i < 10; i++) await send(`/custom/${path}`, headers);

							expect(requests).toHaveLength(10);
							await vi.waitFor(
								async () => {
									await collectGarbage();
									// the engine may hold on to the last one
									expect(requests.filter((request) => request.deref()).length).toBeLessThan(3);
								},
								{ timeout: 2000 },
							);
						});
					}

					it(`should cancel an onEndpointFetchError response that goes quiet after its headers when the client leaves`, async () => {
						let cancelled = false;
						let handlerReturned!: () => void;
						const handlerReturning = new Promise<void>((resolve) => (handlerReturned = resolve));
						fallbackResponse = () => {
							handlerReturned();
							return new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), {
								headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
							});
						};

						const request = http.get(`${gatewayUrl}/fallback/page`, {
							headers: REQUEST_TYPES['soft navigation'].headers,
							agent: false,
						});
						request.on('error', () => {});
						await handlerReturning;
						await new Promise((resolve) => setTimeout(resolve, 50));
						expect(cancelled).toBe(false);
						request.destroy();

						await vi.waitFor(() => expect(cancelled).toBe(true), { timeout: 2000 });
					});

					it(`should release the requests of a client that left before the endpoint function returned`, async () => {
						const requests: WeakRef<Request>[] = [];
						for (let i = 0; i < 10; i++) {
							let answer!: () => void;
							const functionCalled = new Promise<void>((called) => {
								customEndpoint = (request) => {
									requests.push(new WeakRef(request));
									const ownRequest = originRequest(request);
									called();
									return new Promise((resolve) => (answer = () => resolve(ownRequest)));
								};
							});
							const request = http.get(`${gatewayUrl}/custom/page`, {
								headers: REQUEST_TYPES['pierced navigation'].headers,
								agent: false,
							});
							request.on('error', () => {});
							await functionCalled;
							request.destroy();
							await new Promise((resolve) => setTimeout(resolve, 20));
							answer();
						}

						await vi.waitFor(
							async () => {
								await collectGarbage();
								expect(requests.filter((request) => request.deref()).length).toBeLessThan(3);
							},
							{ timeout: 2000 },
						);
					});

					it(`should cancel the error page of a function when the client left before it was needed`, async () => {
						let answer!: (response: Response) => void;
						const functionCalled = new Promise<void>((called) => {
							customEndpoint = () => {
								called();
								return new Promise((resolve) => (answer = resolve));
							};
						});
						const request = http.get(`${gatewayUrl}/own-error-page/page`, {
							headers: REQUEST_TYPES['soft navigation'].headers,
							agent: false,
						});
						request.on('error', () => {});
						await functionCalled;
						request.destroy();
						await new Promise((resolve) => setTimeout(resolve, 20));

						let cancelled = false;
						answer(
							new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), {
								status: 500,
								headers: { 'content-type': 'text/html' },
							}),
						);

						await vi.waitFor(() => expect(cancelled).toBe(true), { timeout: 2000 });
					});

					it(`should release the connection to a fragment whose error page nobody reads`, async () => {
						const originServer = servers[0];
						for (const server of servers.splice(1)) server.close();
						await startGateway({ mode: 'production' });
						let closed = false;
						originOverride = (_req, res) => {
							res.on('close', () => (closed = true));
							res.writeHead(500, { 'content-type': 'text/html' }).end('x'.repeat(4 * 1024 * 1024));
							return true;
						};

						const response = await sendTo('URL endpoint', 'pierced navigation');

						expect(response.text).toContain('Sorry, something went wrong');
						await vi.waitFor(() => expect(closed).toBe(true), { timeout: 2000 });
						expect(await openConnections(originServer)).toBe(0);
					});
				});

				it(`should abort the response when the encoded html turns out malformed after it started streaming`, async () => {
					originOverride = (_req, res) => {
						res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
						const gzip = zlib.createGzip();
						gzip.on('data', (chunk) => res.write(chunk));
						gzip.write('<body><p>first chunk</p>');
						gzip.flush(() => {
							// let the first chunk reach the client, then send garbage
							setTimeout(() => res.end(Buffer.from('this is not gzip'.repeat(10))), 50);
						});
						return true;
					};

					await expect(sendTo('URL endpoint', 'soft navigation')).rejects.toThrow(/aborted|socket hang up/);
				});

				it(`should compress the fragment's own error page again when onEndpointFetchError returns it`, async () => {
					customEndpoint = () =>
						new Response(new Uint8Array(zlib.brotliCompressSync(FRAGMENT_HTML)), {
							status: 500,
							headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
						});

					const response = await send('/own-error-page/page', {
						...REQUEST_TYPES['soft navigation'].headers,
						'accept-encoding': ACCEPT_ALL,
					});

					expect(response.status).toBe(500);
					expect(response.headers['content-encoding']).toBe('br');
					expect(response.text).toBe(REWRITTEN_FRAGMENT_HTML);
				});

				it(`should serve the fragment's error fallback for br html that a function rebuilt from a fetched response`, async () => {
					// the function's fetch() decoded the html, but nothing tells the gateway so
					origin.encoding = 'br';

					const response = await sendTo('function endpoint that rebuilds a fetched response', 'soft navigation');

					expect(response.status).toBe(500);
					expect(response.text).toContain('Failed to fetch fragment!');
					expect(response.text).toContain('Endpoint: a fetch function<br>');
					expect(response.text).toContain(`decode content-encoding &#34;br&#34;: `);
				});

				it(`should decode an encoded onEndpointFetchError response before piercing it`, async () => {
					fallbackResponse = () =>
						new Response(new Uint8Array(zlib.gzipSync('<p>encoded fallback</p>')), {
							headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
						});

					const response = await send('/fallback/page', {
						'sec-fetch-dest': 'document',
						'accept-encoding': ACCEPT_ALL,
					});

					expect(response.status).toBe(200);
					expect(response.text).toContain('<wf-document><p>encoded fallback</p></wf-document>');
				});

				it(`should drop the stale encoding headers of an onEndpointFetchError response that fetch() decoded`, async () => {
					origin.encoding = 'br';
					fallbackResponse = () => fetch(`${originUrl}/error-page`);

					const softNavigation = await send('/fallback/page', {
						...REQUEST_TYPES['soft navigation'].headers,
						'accept-encoding': ACCEPT_ALL,
					});
					const asset = await send('/fallback/app.js', { 'sec-fetch-dest': 'script', 'accept-encoding': ACCEPT_ALL });

					// rewritten, and sent in the encoding it had
					expect(softNavigation.headers['content-encoding']).toBe('br');
					expect(softNavigation.text).toBe(REWRITTEN_FRAGMENT_HTML);
					// passed through, as fetch() left it
					expect(asset.headers['content-encoding']).toBeUndefined();
					expect(asset.body.toString()).toBe(FRAGMENT_HTML);
				});
			});
		});
	});
}

describe('web middleware: content encoding', () => {
	// The web middleware runs where the runtime handles compression: workerd decodes the bodies that are read and
	// encodes the ones that are sent, and a service worker gets decoded bodies from the browser.
	let fragmentRequest: Request;

	function createMiddleware(mode: 'development' | 'production' = 'production') {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.fragment',
			routes: { navigations: ['/fragment/:_*'], assets: ['/fragment/:_*'] },
			endpoint: (async (request: Request) => {
				fragmentRequest = request;
				// on workerd a body that the runtime decoded still has the headers of the encoded payload
				return new Response('<body>fragment</body>', {
					headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', etag: '"v1"' },
				});
			}) as typeof fetch,
		});
		return getWebMiddleware(gateway, { mode });
	}

	const appShell = () =>
		Promise.resolve(new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }));

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	for (const [requestType, headers] of [
		['an asset', { 'sec-fetch-dest': 'script' }],
		['a soft navigation', { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' }],
		['a pierced navigation', { 'sec-fetch-dest': 'document' }],
	] as const) {
		it(`should leave the negotiation of ${requestType} to the runtime on workerd`, async () => {
			vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
			const acceptEncoding = `${ACCEPT_ALL}, ${UNKNOWN}`;

			const response = await createMiddleware()(
				new Request('http://localhost/fragment/page', { headers: { ...headers, 'accept-encoding': acceptEncoding } }),
				appShell,
			);

			expect(fragmentRequest.headers.get('accept-encoding')).toBe(acceptEncoding);
			expect(response.headers.get('x-wf-decoded-encoding')).toBeNull();
			if (requestType !== 'a pierced navigation') {
				// Workerd encodes the body it sends to match this header. Html that the gateway rewrote is sent without it,
				// because workerd would hold it back until the end.
				expect(response.headers.get('content-encoding')).toBe(requestType === 'an asset' ? 'gzip' : null);
				// a strong ETag doesn't fit html that the gateway rewrote
				expect(response.headers.get('etag')).toBe(requestType === 'an asset' ? '"v1"' : 'W/"v1"');
				expect(response.headers.get('vary') ?? '').not.toContain('Accept-Encoding');
			}
			expect(await response.text()).toContain(requestType === 'an asset' ? '<body>fragment' : '<wf-body>fragment');
		});
	}

	describe('on Deno, whose fetch() decodes gzip and br but keeps their headers', () => {
		/** Answers like Deno's fetch(), which leaves other encodings alone. */
		function stubDeno(encoding: string, content: string, type: string) {
			vi.stubGlobal('Deno', {});
			const requests: Request[] = [];
			vi.stubGlobal('fetch', async (request: Request) => {
				requests.push(request);
				const body = ['gzip', 'br'].includes(encoding) ? content : encoders[encoding](Buffer.from(content));
				const response = new Response(body as BodyInit, {
					headers: { 'content-type': type, 'content-encoding': encoding, 'content-length': '7', etag: '"v1"' },
				});
				Object.defineProperty(response, 'url', { value: request.url });
				return response;
			});
			const gateway = new FragmentGateway();
			const register = (name: string, endpoint: string | typeof fetch) =>
				gateway.registerFragment({
					fragmentId: `test.${name}`,
					routes: { navigations: [`/${name}/:_*`], assets: [`/${name}/:_*`] },
					endpoint,
				});
			register('url', 'http://fragment.test');
			register('function', ((request: Request) => fetch(request)) as typeof fetch);
			return { middleware: getWebMiddleware(gateway), requests };
		}

		for (const endpointKind of ['url', 'function']) {
			for (const encoding of ['gzip', 'br']) {
				it(`should drop the stale headers of a ${encoding} asset of a fragment with a ${endpointKind} endpoint`, async () => {
					const { middleware, requests } = stubDeno(encoding, SCRIPT, 'text/javascript');

					const response = await middleware(
						new Request(`http://localhost/${endpointKind}/app.js`, {
							headers: { 'sec-fetch-dest': 'script', 'accept-encoding': ACCEPT_ALL },
						}),
						appShell,
					);

					expect(requests[0].headers.get('accept-encoding')).toBe(ACCEPT_ALL);
					expect(response.headers.get('content-encoding')).toBeNull();
					expect(response.headers.get('content-length')).toBeNull();
					expect(response.headers.get('etag')).toBe('W/"v1"');
					expect(await response.text()).toBe(SCRIPT);
				});
			}
		}

		for (const [description, isEncoded] of [
			['drop the stale headers of a gzip asset that a function rebuilt from a fetched response', false],
			['keep the headers of a gzip asset that a function encoded itself', true],
		] as const) {
			it(`should ${description}`, async () => {
				vi.stubGlobal('Deno', {});
				const gateway = new FragmentGateway();
				gateway.registerFragment({
					fragmentId: 'test.function',
					routes: { navigations: ['/function/:_*'], assets: ['/function/:_*'] },
					// a response that the app built has no url, so only the body tells if it's still encoded
					endpoint: async () =>
						new Response(isEncoded ? new Uint8Array(zlib.gzipSync(SCRIPT)) : SCRIPT, {
							headers: { 'content-type': 'text/javascript', 'content-encoding': 'gzip', 'content-length': '7' },
						}),
				});

				const response = await getWebMiddleware(gateway)(
					new Request('http://localhost/function/app.js', { headers: { 'sec-fetch-dest': 'script' } }),
					appShell,
				);

				expect(response.headers.get('content-encoding')).toBe(isEncoded ? 'gzip' : null);
				expect(response.headers.get('content-length')).toBe(isEncoded ? '7' : null);
				const body = Buffer.from(await response.arrayBuffer());
				expect((isEncoded ? zlib.gunzipSync(body) : body).toString()).toBe(SCRIPT);
			});
		}

		it("should cancel a function's response that goes quiet after its headers when the client leaves", async () => {
			vi.stubGlobal('Deno', {});
			let cancelled = false;
			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'function',
				routePatterns: ['/function/:_*'],
				endpoint: async () =>
					new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), {
						headers: { 'content-type': 'text/javascript', 'content-encoding': 'gzip' },
					}),
			});
			const client = new AbortController();
			getWebMiddleware(gateway)(
				new Request('http://localhost/function/app.js', {
					headers: { 'sec-fetch-dest': 'script' },
					signal: client.signal,
				}),
				async () => new Response(null, { status: 404 }),
			).catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(cancelled).toBe(false);
			client.abort();

			await vi.waitFor(() => expect(cancelled).toBe(true), { timeout: 2000 });
		});

		it('should not return a part of a response as if it were complete when the client leaves', async () => {
			vi.stubGlobal('Deno', {});
			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'test.function',
				routePatterns: ['/function/:_*'],
				endpoint: async () =>
					new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array([0x1f])) }), {
						headers: { 'content-type': 'text/javascript', 'content-encoding': 'gzip' },
					}),
			});
			const client = new AbortController();
			const responding = getWebMiddleware(gateway)(
				new Request('http://localhost/function/app.js', {
					headers: { 'sec-fetch-dest': 'script' },
					signal: client.signal,
				}),
				async () => new Response(null, { status: 404 }),
			);
			await new Promise((resolve) => setTimeout(resolve, 50));
			client.abort();

			const response = await responding;
			await expect(response.arrayBuffer()).rejects.toThrow('aborted');
		});

		it('should pass an asset through in an encoding that Deno leaves alone', async () => {
			const { middleware } = stubDeno('deflate', SCRIPT, 'text/javascript');

			const response = await middleware(
				new Request('http://localhost/url/app.js', { headers: { 'sec-fetch-dest': 'script' } }),
				appShell,
			);

			expect(response.headers.get('content-encoding')).toBe('deflate');
			expect(zlib.inflateSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(SCRIPT);
		});

		it('should ask for html that it rewrites only in encodings that Deno decodes, when it sends the request itself', async () => {
			const { middleware, requests } = stubDeno('br', FRAGMENT_HTML, 'text/html');

			const response = await middleware(
				new Request('http://localhost/url/page', {
					headers: { ...REQUEST_TYPES['soft navigation'].headers, 'accept-encoding': ACCEPT_ALL },
				}),
				appShell,
			);

			expect(requests[0].headers.get('accept-encoding')).toBe('gzip, br');
			expect(response.headers.get('content-encoding')).toBeNull();
			expect(await response.text()).toBe(REWRITTEN_FRAGMENT_HTML);
		});

		it('should ask an endpoint function and the app shell for uncompressed html that it rewrites', async () => {
			vi.stubGlobal('Deno', {});
			// nothing decodes what an app in this process compressed
			const compressingApp = (html: string) => async (request?: Request) => {
				const compress = request?.headers.get('accept-encoding')?.includes('gzip');
				return new Response(compress ? new Uint8Array(zlib.gzipSync(html)) : html, {
					headers: { 'content-type': 'text/html', ...(compress && { 'content-encoding': 'gzip' }) },
				});
			};
			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'test.app',
				routes: { navigations: ['/app/:_*'], assets: ['/app/:_*'] },
				endpoint: compressingApp('<p>fragment</p>'),
			});
			const request = new Request('http://localhost/app/page', {
				headers: { 'sec-fetch-dest': 'document', 'accept-encoding': ACCEPT_ALL },
			});

			const response = await getWebMiddleware(gateway)(request, (shellRequest = request) =>
				compressingApp('<html><body><h1>shell</h1></body></html>')(shellRequest),
			);

			const text = await response.text();
			expect(text).toContain('<h1>shell</h1>');
			expect(text).toContain('<p>fragment</p>');
		});
	});

	describe('on Node.js, for example in Vercel Routing Middleware', () => {
		const servers: http.Server[] = [];
		beforeEach(() => {
			vi.stubGlobal('fetch', (fetch as unknown as { unpatchedFetch?: typeof fetch }).unpatchedFetch ?? fetch);
		});
		afterEach(() => {
			for (const server of servers.splice(0)) {
				server.close();
				server.closeAllConnections();
			}
		});

		it.each([
			['7.10.0', 'zstd'],
			['7.11.0', null],
			['8.0.0', null],
		])('should go by whether undici %s decodes zstd', async (undici, contentEncoding) => {
			vi.stubGlobal('process', { ...process, versions: { ...process.versions, undici } });
			vi.stubGlobal('fetch', async (request: Request) => {
				const response = new Response('body', { headers: { 'content-encoding': 'zstd' } });
				return Object.defineProperty(response, 'url', { value: request.url });
			});
			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'test.fragment',
				routes: { navigations: ['/fragment/:_*'], assets: ['/fragment/:_*'] },
				endpoint: 'http://fragment.test',
			});

			const response = await getWebMiddleware(gateway)(
				new Request('http://localhost/fragment/app.js', { headers: { 'sec-fetch-dest': 'script' } }),
				appShell,
			);

			expect(response.headers.get('content-encoding')).toBe(contentEncoding);
		});

		for (const encoding of ENCODINGS) {
			it(`should pass on ${encoding} responses that match their headers, and rewrite html`, async () => {
				const server = http.createServer((req, res) => {
					const [type, content] = req.url!.endsWith('.js')
						? ['text/javascript', SCRIPT]
						: ['text/html', req.headers['x-fragment-mode'] ? FRAGMENT_HTML : SHELL_HTML];
					// answers in this encoding whatever it is asked for, unless it is asked for none
					const encode = req.headers['accept-encoding'] !== 'identity';
					const bytes = encode ? encoders[encoding](Buffer.from(content)) : Buffer.from(content);
					res.writeHead(200, {
						'content-type': type,
						'content-length': bytes.length,
						...(encode && { 'content-encoding': encoding }),
					});
					res.end(bytes);
				});
				servers.push(server);
				const origin = await listen(server);
				const gateway = new FragmentGateway();
				gateway.registerFragment({
					fragmentId: 'test.fragment',
					routes: { navigations: ['/fragment/:_*'], assets: ['/fragment/:_*'] },
					endpoint: origin,
				});
				const middleware = getWebMiddleware(gateway);
				const get = (path: string, headers: Record<string, string>) => {
					const request = new Request(`http://localhost${path}`, {
						headers: { ...headers, 'accept-encoding': ACCEPT_ALL },
					});
					return middleware(request, (shellRequest = request) => fetch(new Request(origin + path, shellRequest)));
				};

				// fetch() decodes zstd only on newer versions of Node.js, and passes it on as it is on others
				const decoded = encoding !== 'zstd' || fetchDecodesZstd;
				const asset = await get('/fragment/app.js', { 'sec-fetch-dest': 'script' });
				expect(asset.headers.get('content-encoding')).toBe(decoded ? null : encoding);
				if (decoded) expect(asset.headers.get('content-length')).toBeNull();
				const body = Buffer.from(await asset.arrayBuffer());
				expect((decoded ? body : decoders[encoding](body)).toString()).toBe(SCRIPT);

				if (!decoded) return;
				const softNavigation = await get('/fragment/page', REQUEST_TYPES['soft navigation'].headers);
				expect(await softNavigation.text()).toBe(REWRITTEN_FRAGMENT_HTML);
				const page = await (await get('/fragment/page', { 'sec-fetch-dest': 'document' })).text();
				expect(page).toContain('app shell');
				expect(page).toContain('fragment content');
			});
		}

		// fetch() on Node.js cancels the body of a response that is garbage collected before somebody reads it
		for (const [endpointKind, createEndpoint] of Object.entries<(origin: string) => FragmentConfig['endpoint']>({
			'string endpoint': (origin) => origin,
			'function that calls fetch()': (origin) => (request) =>
				fetch(new Request(origin + new URL(request.url).pathname, request)),
			'function that rebuilds a response of fetch()': (origin) => async (request) => {
				const { body, headers } = await fetch(new Request(origin + new URL(request.url).pathname, request));
				return new Response(body, { headers: { 'content-type': headers.get('content-type')! } });
			},
		})) {
			for (const slowPart of ['app shell', 'fragment']) {
				it(`should pierce all of a fragment with a ${endpointKind} when the ${slowPart} is slow`, async () => {
					const server = http.createServer((req, res) => {
						const part = req.url === '/shell' ? 'app shell' : 'fragment';
						const respond = () => {
							const encode = req.headers['accept-encoding']?.includes('gzip');
							const html = Buffer.from(part === 'fragment' ? FRAGMENT_HTML : SHELL_HTML);
							res.writeHead(200, { 'content-type': 'text/html', ...(encode && { 'content-encoding': 'gzip' }) });
							res.end(encode ? zlib.gzipSync(html) : html);
						};
						if (part !== slowPart) return respond();
						// the other part has arrived by then, and waits for this one
						setTimeout(() => void collectGarbage().then(respond), 100);
					});
					servers.push(server);
					const origin = await listen(server);
					const gateway = new FragmentGateway();
					gateway.registerFragment({
						fragmentId: 'test.fragment',
						routes: { navigations: ['/fragment/:_*'] },
						endpoint: createEndpoint(origin),
					});

					const response = await getWebMiddleware(gateway)(
						new Request('http://localhost/fragment/page', {
							headers: { 'sec-fetch-dest': 'document', 'accept-encoding': ACCEPT_ALL },
						}),
						async () => fetch(`${origin}/shell`, { headers: { 'accept-encoding': 'identity' } }),
					);

					const page = await response.text();
					expect(page).toContain('app shell');
					expect(page).toContain('fragment content');
					expect(page).toContain('</body></html>');
				});
			}
		}

		it('should give a HEAD request the headers of a GET', async () => {
			const server = http.createServer((req, res) => {
				const bytes = zlib.gzipSync(SCRIPT);
				res.writeHead(200, {
					'content-type': 'text/javascript',
					'content-encoding': 'gzip',
					'content-length': bytes.length,
					etag: '"v1"',
				});
				res.end(bytes);
			});
			servers.push(server);
			const gateway = new FragmentGateway();
			const endpoint = await listen(server);
			gateway.registerFragment({ fragmentId: 'test.fragment', routes: { assets: ['/fragment/:_*'] }, endpoint });

			for (const method of ['GET', 'HEAD']) {
				const { headers } = await getWebMiddleware(gateway)(
					new Request('http://localhost/fragment/app.js', { method, headers: { 'sec-fetch-dest': 'script' } }),
					appShell,
				);

				expect(headers.get('content-encoding'), method).toBeNull();
				expect(headers.get('content-length'), method).toBeNull();
				expect(headers.get('etag'), method).toBe('W/"v1"');
			}
		});

		it('should pass on a range of an asset uncompressed, because fetch() decodes what it gets', async () => {
			const server = http.createServer((req, res) => {
				const encode = req.headers['accept-encoding']?.includes('gzip');
				const bytes = encode ? zlib.gzipSync(SCRIPT) : Buffer.from(SCRIPT);
				res.writeHead(206, {
					'content-type': 'text/javascript',
					'content-range': `bytes 5-14/${bytes.length}`,
					...(encode && { 'content-encoding': 'gzip' }),
				});
				res.end(bytes.subarray(5, 15));
			});
			servers.push(server);
			const gateway = new FragmentGateway();
			const endpoint = await listen(server);
			gateway.registerFragment({ fragmentId: 'test.fragment', routes: { assets: ['/fragment/:_*'] }, endpoint });

			const response = await getWebMiddleware(gateway)(
				new Request('http://localhost/fragment/app.js', {
					headers: { 'sec-fetch-dest': 'script', 'accept-encoding': ACCEPT_ALL, range: 'bytes=5-14' },
				}),
				appShell,
			);

			expect(response.status).toBe(206);
			expect(response.headers.get('content-range')).toBe(`bytes 5-14/${SCRIPT.length}`);
			expect(await response.text()).toBe(SCRIPT.slice(5, 15));
		});
	});

	it(`should not pass the gateway's intent on to the user's next() or to a function endpoint`, async () => {
		vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
		const next = vi.fn(appShell);
		const gateway = new FragmentGateway();
		const endpoint = vi.fn(async () => new Response('<p>fragment</p>', { headers: { 'content-type': 'text/html' } }));
		gateway.registerFragment({
			fragmentId: 'test.fragment',
			routes: { navigations: ['/fragment/:_*'], assets: ['/fragment/:_*'] },
			endpoint: endpoint as unknown as typeof fetch,
		});

		await getWebMiddleware(gateway)(
			new Request('http://localhost/fragment/page', { headers: { 'sec-fetch-dest': 'document' } }),
			next,
		);

		expect(next.mock.calls).toEqual([[]]);
		expect(endpoint.mock.calls).toEqual([[expect.any(Request), { redirect: 'manual' }]]);
	});

	it(`should pass Accept-Encoding to a fragment as it is on workerd, in development mode too`, async () => {
		const request = () =>
			new Request('http://localhost/fragment/app.js', {
				headers: { 'sec-fetch-dest': 'script', 'accept-encoding': 'zstd, br' },
			});

		vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
		await createMiddleware('development')(request(), appShell);
		expect(fragmentRequest.headers.get('accept-encoding')).toBe('zstd, br');

		await createMiddleware('production')(request(), appShell);
		expect(fragmentRequest.headers.get('accept-encoding')).toBe('zstd, br');
	});

	// The gateway used to set `Content-Encoding: identity` here in development mode, to work around Miniflare
	// buffering compressed responses: https://github.com/cloudflare/workers-sdk/issues/8004, fixed in wrangler 4.176.2
	it(`should keep an asset's Content-Encoding on workerd, in development mode too`, async () => {
		vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });

		const response = await createMiddleware('development')(
			new Request('http://localhost/fragment/app.js', {
				headers: { 'sec-fetch-dest': 'script', 'accept-encoding': 'gzip' },
			}),
			appShell,
		);

		expect(response.headers.get('content-encoding')).toBe('gzip');
	});
});
