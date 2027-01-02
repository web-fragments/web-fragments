/**
 * Content encoding (compression) in the gateway on workerd, the runtime of Cloudflare Workers.
 *
 * The gateway has no compression code there: workerd decodes the bodies that the gateway reads, and encodes the ones it
 * sends to match their headers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { build, type Rollup } from 'vite';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';

const FRAGMENT_HTML = `<html><head></head><body><p>${'fragment '.repeat(200)}</p></body></html>`;
const REWRITTEN_FRAGMENT_HTML = FRAGMENT_HTML.replace(/(<\/?)(html|head|body)>/g, '$1wf-$2>');
const SHELL_HTML = `<html><head></head><body><h1>${'shell '.repeat(200)}</h1></body></html>`;
const SCRIPT = `globalThis.asset = '${'z'.repeat(2000)}';`;

const ASSET = { 'sec-fetch-dest': 'script' };
const SOFT_NAVIGATION = { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' };
const NAVIGATION = { 'sec-fetch-dest': 'document' };

const codecs = {
	gzip: { encode: zlib.gzipSync, decode: zlib.gunzipSync, encoder: zlib.createGzip, decoder: zlib.createGunzip },
	br: {
		encode: zlib.brotliCompressSync,
		decode: zlib.brotliDecompressSync,
		encoder: zlib.createBrotliCompress,
		decoder: zlib.createBrotliDecompress,
	},
};

describe('web middleware on workerd: content encoding', () => {
	let origin: http.Server;
	let worker: Miniflare;
	let workerUrl: URL;
	let encoding: keyof typeof codecs | null;
	/** takes over a request to the origin when it returns true */
	let originOverride: ((req: http.IncomingMessage, res: http.ServerResponse) => boolean) | undefined;

	beforeAll(async () => {
		origin = http.createServer((req, res) => {
			if (originOverride?.(req, res)) return;
			const [content, type] = req.url!.endsWith('.js')
				? [SCRIPT, 'text/javascript']
				: [req.url === '/app-shell' ? SHELL_HTML : FRAGMENT_HTML, 'text/html'];
			const body = encoding ? codecs[encoding].encode(content) : Buffer.from(content);
			res.writeHead(200, {
				'content-type': type,
				'content-length': body.length,
				...(encoding && { 'content-encoding': encoding }),
			});
			res.end(req.method === 'HEAD' ? undefined : body);
		});
		await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));

		const [{ output }] = (await build({
			configFile: false,
			logLevel: 'error',
			resolve: { conditions: ['workerd', 'worker', 'module'] },
			build: {
				write: false,
				lib: { entry: new URL('./workerd-gateway.ts', import.meta.url).pathname, formats: ['es'] },
				rollupOptions: { output: { codeSplitting: false } },
			},
		})) as Rollup.RollupOutput[];

		worker = new Miniflare(
			convertV4MiniflareOptions({
				host: '127.0.0.1',
				modules: true,
				script: output[0].code,
				compatibilityDate: '2026-12-01',
				bindings: { ORIGIN: `http://127.0.0.1:${(origin.address() as AddressInfo).port}` },
			}),
		);
		workerUrl = await worker.ready;
	}, 30_000);

	afterAll(async () => {
		await worker?.dispose();
		origin.close();
		origin.closeAllConnections();
	});

	beforeEach(() => {
		encoding = null;
		originOverride = undefined;
	});

	/** Sends a request without decoding the response. */
	const request = (path: string, headers: Record<string, string>, method = 'GET') =>
		new Promise<http.IncomingMessage>((resolve, reject) => {
			http.request(new URL(path, workerUrl), { method, headers, agent: false }, resolve).on('error', reject).end();
		});

	async function send(path: string, headers: Record<string, string>, method?: string) {
		const response = await request(path, headers, method);
		const chunks: Buffer[] = [];
		for await (const chunk of response) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		const contentEncoding = response.headers['content-encoding'] as keyof typeof codecs | undefined;
		return {
			status: response.statusCode,
			contentEncoding,
			text: (contentEncoding && body.length ? codecs[contentEncoding].decode(body) : body).toString(),
		};
	}

	for (const endpointKind of ['url', 'function']) {
		for (const contentEncoding of [null, 'gzip', 'br'] as const) {
			// Miniflare encodes in the first encoding that the client accepts, whatever the Worker's response says
			const accept = { 'accept-encoding': contentEncoding ?? 'gzip, br' };

			it(`should pass a ${contentEncoding ?? 'plain'} asset of a fragment with a ${endpointKind} endpoint through`, async () => {
				encoding = contentEncoding;
				const response = await send(`/${endpointKind}/app.js`, { ...ASSET, ...accept });
				expect(response.status).toBe(200);
				expect(response.text).toBe(SCRIPT);
				if (contentEncoding) expect(response.contentEncoding).toBe(contentEncoding);
			});

			it(`should rewrite ${contentEncoding ?? 'plain'} html of a fragment with a ${endpointKind} endpoint`, async () => {
				encoding = contentEncoding;
				const softNavigation = await send(`/${endpointKind}/page`, { ...SOFT_NAVIGATION, ...accept });
				expect(softNavigation.text).toBe(REWRITTEN_FRAGMENT_HTML);

				const pierced = await send(`/${endpointKind}/page`, { ...NAVIGATION, ...accept });
				expect(pierced.text).toContain('<h1>shell');
				expect(pierced.text).toContain(`<wf-document>${REWRITTEN_FRAGMENT_HTML}</wf-document>`);
			});
		}
	}

	it('should serve a client that accepts no encoding', async () => {
		encoding = 'gzip';
		const response = await send('/url/app.js', { ...ASSET, 'accept-encoding': 'identity' });
		expect(response.contentEncoding).toBeUndefined();
		expect(response.text).toBe(SCRIPT);
	});

	it('should answer a HEAD request without a body', async () => {
		encoding = 'gzip';
		const response = await send('/url/app.js', { ...ASSET, 'accept-encoding': 'gzip' }, 'HEAD');
		expect(response).toEqual({ status: 200, contentEncoding: 'gzip', text: '' });
	});

	// workerd doesn't flush what it encodes, so html that leaves the gateway with a Content-Encoding arrives all at once
	for (const contentEncoding of ['gzip', 'br'] as const) {
		for (const [name, url, headers] of [
			['a soft navigation', '/url/page', SOFT_NAVIGATION],
			['the app shell of a pierced page', '/app-shell', NAVIGATION],
		] as const) {
			it(`should stream html that arrives in ${contentEncoding} and is rewritten: ${name}`, async () => {
				let sendRest!: () => void;
				let restSent = false;
				originOverride = (req, res) => {
					if (req.url !== url) return false;
					res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': contentEncoding });
					const encoder = codecs[contentEncoding].encoder();
					encoder.pipe(res);
					encoder.write('<html><head></head><body><p>first</p>');
					encoder.flush();
					sendRest = () => {
						restSent = true;
						encoder.end('<p>second</p></body></html>');
					};
					return true;
				};
				// if the first part is held back, send the rest anyway, so that the test fails on its expectation
				const timer = setTimeout(() => sendRest(), 1000);

				const response = await request('/url/page', { ...headers, 'accept-encoding': 'identity' });
				let text = '';
				let firstArrivedAlone = false;
				for await (const chunk of response) {
					text += chunk;
					if (!restSent && text.includes('<p>first</p>')) {
						firstArrivedAlone = true;
						clearTimeout(timer);
						sendRest();
					}
				}
				expect(text).toContain('<p>second</p>');
				expect(firstArrivedAlone).toBe(true);
			}, 3000);
		}
	}

	for (const contentEncoding of ['gzip', 'br'] as const) {
		it(`should stream a ${contentEncoding} asset chunk by chunk`, async () => {
			let sendRest!: () => void;
			let restSent = false;
			originOverride = (_req, res) => {
				res.writeHead(200, { 'content-type': 'text/javascript', 'content-encoding': contentEncoding });
				const encoder = codecs[contentEncoding].encoder();
				encoder.pipe(res);
				encoder.write('first;');
				encoder.flush();
				sendRest = () => {
					restSent = true;
					encoder.end('second;');
				};
				return true;
			};

			const response = await request('/url/app.js', { ...ASSET, 'accept-encoding': contentEncoding });
			let text = '';
			for await (const chunk of response.pipe(codecs[contentEncoding].decoder())) {
				text += chunk;
				if (!restSent) {
					expect(text).toBe('first;');
					sendRest();
				}
			}
			expect(text).toBe('first;second;');
		}, 3000);
	}

	// workerd's HTMLRewriter holds an inserted stream back until it ends, see
	// https://github.com/web-fragments/web-fragments/issues/547
	describe('pierced fragments', () => {
		const APP_SHELLS = {
			'into <web-fragment>':
				'<html><head></head><body><web-fragment fragment-id="test.url"></web-fragment><i>tail</i></body></html>',
			'at the end of <body>': '<html><head></head><body><i>tail</i></body></html>',
		};

		/** Answers the app shell request, and lets the test write the fragment's html. */
		function serve(appShell: string) {
			return new Promise<http.ServerResponse>((resolve) => {
				originOverride = (req, res) => {
					res.writeHead(200, { 'content-type': 'text/html' });
					if (req.url === '/app-shell') res.end(appShell);
					else resolve(res);
					return true;
				};
			});
		}

		for (const [place, appShell] of Object.entries(APP_SHELLS)) {
			it(`should stream a fragment that is pierced ${place}`, async () => {
				const fragment = serve(appShell);
				const responsePromise = request('/url/page', NAVIGATION);
				(await fragment).write('<p>first</p>');
				const response = await responsePromise;

				let text = '';
				let secondSent = false;
				for await (const chunk of response) {
					text += chunk;
					if (!secondSent && text.includes('<p>first</p>')) {
						secondSent = true;
						(await fragment).end('<p>second</p>');
					}
				}
				expect(text).toContain('<wf-document><p>first</p><p>second</p></wf-document>');
				expect(text.indexOf('<wf-document>') < text.indexOf('<i>tail</i>')).toBe(place === 'into <web-fragment>');
				expect(text).toMatch(/<i>tail<\/i>.*<\/body><\/html>$/s);
				expect(text).not.toContain('<!--');
			}, 3000);
		}

		it('should abort the page if the fragment fails midway', async () => {
			const fragment = serve(APP_SHELLS['into <web-fragment>']);
			const responsePromise = request('/url/page', NAVIGATION);
			(await fragment).write('<p>first</p><div class="cut');
			const response = await responsePromise;

			let text = '';
			await expect(
				(async () => {
					for await (const chunk of response) {
						text += chunk;
						if (text.includes('<p>first</p>')) (await fragment).destroy();
					}
				})(),
			).rejects.toThrow('aborted');
			expect(text).not.toContain('tail');
		}, 3000);

		it('should read the fragment only as fast as the client reads the page', async () => {
			const fragment = serve(APP_SHELLS['into <web-fragment>']);
			const responsePromise = request('/url/page', NAVIGATION);
			const fragmentResponse = await fragment;
			const paragraph = `<p>${'x'.repeat(64 * 1024)}</p>`;
			const total = 1000;
			let sent = 0;
			const sendMore = () => {
				while (sent < total && !fragmentResponse.destroyed) {
					sent++;
					if (!fragmentResponse.write(paragraph)) return void fragmentResponse.once('drain', sendMore);
				}
			};
			sendMore();

			// nobody reads the page, so the fragment has to stop once the buffers in between are full
			const response = await responsePromise;
			let previous = -1;
			while (sent !== previous) {
				previous = sent;
				await new Promise((resolve) => setTimeout(resolve, 300));
			}
			expect(sent).toBeLessThan(total / 2);
			response.destroy();
		}, 10_000);
	});
});
