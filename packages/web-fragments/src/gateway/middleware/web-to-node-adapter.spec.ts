import http from 'node:http';
import stream from 'node:stream';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { webToNodeMiddleware } from './web-to-node-adapter';

describe('webToNodeMiddleware()', () => {
	const servers: http.Server[] = [];

	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
	});

	/**
	 * Starts a server with the middleware.
	 *
	 * @param origin what follows the middleware: the app that sends the origin response
	 */
	async function listen(
		middleware: ReturnType<typeof webToNodeMiddleware>,
		origin: http.RequestListener = (_req, res) => res.end('next'),
	) {
		const server = http.createServer((req, res) => void middleware(req, res, () => origin(req, res)));
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	}

	test('aborts only the failing response when its body errors midway, and keeps serving', async () => {
		let requestCount = 0;
		const base = await listen(
			webToNodeMiddleware(async () => {
				if (++requestCount > 1) return new Response('ok');

				// the first response sends a chunk, then its body errors
				const failingBody = new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('partial'));
						setTimeout(() => controller.error(new Error('upstream connection dropped')), 20);
					},
				});
				return new Response(failingBody);
			}),
		);

		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			// the client sees an aborted response, not a hung or crashed gateway
			await expect(fetch(base).then((res) => res.text())).rejects.toThrow();
			expect(consoleError).toHaveBeenCalledWith(
				'WF Gateway: response body failed, aborted the response',
				new Error('upstream connection dropped'),
			);
		} finally {
			consoleError.mockRestore();
		}

		// the same gateway still serves the next request
		expect(await fetch(base).then((res) => res.text())).toBe('ok');
	});

	test('answers with a 500 and a logged error when the web middleware rejects', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const base = await listen(webToNodeMiddleware(() => Promise.reject(new Error('unexpected'))));

			const response = await fetch(`${base}/page`);

			expect(response.status).toBe(500);
			expect(await response.text()).toBe('WF Gateway Internal Server Error');
			expect(consoleError).toHaveBeenCalledWith('WF Gateway: failed to handle GET /page', new Error('unexpected'));
		} finally {
			consoleError.mockRestore();
		}
	});

	test('aborts the web request when the client leaves, and not when it got its response', async () => {
		const signals: AbortSignal[] = [];
		const base = await listen(
			webToNodeMiddleware((request) => {
				signals.push(request.signal);
				return request.url.endsWith('/slow') ? new Promise(() => {}) : Promise.resolve(new Response('ok'));
			}),
		);

		await fetch(base).then((response) => response.text());
		const client = new AbortController();
		const slow = fetch(`${base}/slow`, { signal: client.signal });
		await vi.waitFor(() => expect(signals.length).toBe(2));
		client.abort();
		await expect(slow).rejects.toThrow();

		await vi.waitFor(() => expect(signals[1].aborted).toBe(true));
		expect(signals[0].aborted).toBe(false);
	});

	test('serves through a platform whose writeHead() calls flushHeaders(), like a Vercel Function', async () => {
		const middleware = webToNodeMiddleware((request, next) =>
			request.url.endsWith('/shell')
				? next()
				: Promise.resolve(new Response('asset', { headers: { 'x-from': 'web' } })),
		);
		const failures: unknown[] = [];
		const server = http.createServer((req, res) => {
			// oxlint-disable-next-line typescript/unbound-method -- called with the response as its `this`, like the platform does
			const { writeHead } = res;
			res.writeHead = function (this: http.ServerResponse, ...args: any[]) {
				(writeHead as Function).apply(this, args);
				this.flushHeaders();
				return this;
			} as typeof res.writeHead;
			middleware(req, res, () => res.setHeader('x-from', 'origin').end('shell')).catch((error) => {
				failures.push(error);
				res.destroy();
			});
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		for (const [path, from, body] of [
			['/asset', 'web', 'asset'],
			['/shell', 'origin', 'shell'],
		]) {
			const response = await fetch(base + path).catch(() => undefined);
			expect(failures).toEqual([]);
			expect(response!.headers.get('x-from')).toBe(from);
			expect(await response!.text()).toBe(body);
		}
	});

	test('gives a request a body only if it has one', async () => {
		const bodies: (string | null)[] = [];
		const base = await listen(
			webToNodeMiddleware(async (request) => {
				bodies.push(request.body && (await request.text()));
				return new Response('ok');
			}),
		);

		await fetch(base, { method: 'DELETE' });
		await fetch(base, { method: 'OPTIONS' });
		await fetch(base, { method: 'DELETE', body: 'with a length' });
		await fetch(base, {
			method: 'DELETE',
			body: new Blob(['chunked']).stream(),
			duplex: 'half',
		} as RequestInit);

		expect(bodies).toEqual([null, null, 'with a length', 'chunked']);
	});

	describe('an origin response that the web middleware passes on', () => {
		test.each([
			['an object', { 'x-a': '1', 'set-cookie': ['a=1', 'b=2'] }],
			['a flat array', ['x-a', '1', 'set-cookie', 'a=1', 'set-cookie', 'b=2']],
		])('keeps the headers that writeHead() gets as %s, with a status message', async (_kind, headers) => {
			const base = await listen(passThrough, (_req, res) => {
				res.setHeader('x-set', 'yes');
				res.writeHead(201, 'Made', headers as http.OutgoingHttpHeaders).end('body');
			});

			const response = await fetch(base);

			expect(response.status).toBe(201);
			expect(response.statusText).toBe('Made');
			expect(response.headers.get('x-set')).toBe('yes');
			expect(response.headers.get('x-a')).toBe('1');
			expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
			expect(await response.text()).toBe('body');
		});

		test('decodes strings in the encoding that write() and end() are given', async () => {
			const base = await listen(passThrough, (_req, res) => {
				res.write('aGVsbG8g', 'base64');
				res.end('776f726c64', 'hex');
			});

			expect(await fetch(base).then((response) => response.text())).toBe('hello world');
		});

		test('closes the connection when the origin destroys its response before it sent anything', async () => {
			const base = await listen(passThrough, (_req, res) => void res.destroy());

			await expect(fetch(base, { signal: AbortSignal.timeout(2000) })).rejects.toThrow('fetch failed');
		});

		test('sends the headers before the first byte of the body, for event streams', async () => {
			let sendFirstEvent!: () => void;
			const base = await listen(passThrough, (_req, res) => {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.flushHeaders();
				sendFirstEvent = () => res.end('data: first\n\n');
			});

			// resolves once the headers are there
			const response = await fetch(base, { signal: AbortSignal.timeout(2000) });

			expect(response.headers.get('content-type')).toBe('text/event-stream');
			sendFirstEvent();
			expect(await response.text()).toBe('data: first\n\n');
		});

		test('does not let the origin set the internal header', async () => {
			const base = await listen(passThrough, (_req, res) => {
				res.writeHead(200, { 'x-wf-decoded-encoding': 'gzip' }).end('plain');
			});

			const response = await fetch(base, { headers: { 'accept-encoding': 'gzip' } });

			expect(response.headers.get('content-encoding')).toBeNull();
			expect(response.headers.get('x-wf-decoded-encoding')).toBeNull();
			expect(await response.text()).toBe('plain');
		});

		const passThrough = webToNodeMiddleware((_request, next) => next());
		const megabyte = 1024 * 1024;

		/** An endless body, which records how much of it was read and whether it was destroyed. */
		function endlessBody() {
			const state = { bytes: 0, destroyed: false };
			const body = new stream.Readable({
				read() {
					state.bytes += 64 * 1024;
					// leave the event loop some room between the chunks
					setImmediate(() => this.push(Buffer.alloc(64 * 1024, 'x')));
				},
				destroy(error, callback) {
					state.destroyed = true;
					callback(error);
				},
			});
			return { body, state };
		}

		/** Resolves with the number of bytes read once the origin has stopped reading its body. */
		async function bytesReadWhenStalled(state: { bytes: number }) {
			let bytes = -1;
			await vi.waitFor(
				async () => {
					const before = state.bytes;
					await new Promise((resolve) => setTimeout(resolve, 300));
					bytes = state.bytes;
					expect(bytes, 'the origin keeps reading its body').toBe(before);
				},
				{ timeout: 10_000, interval: 0 },
			);
			return bytes;
		}

		test('is read only as fast as the client reads it', async () => {
			const origin = endlessBody();
			const base = await listen(passThrough, (_req, res) => stream.pipeline(origin.body, res, () => {}));

			const response = await fetch(base);
			const reader = response.body!.getReader();
			await reader.read();

			// The client stalls. The buffers of the sockets and of the client fill up, and the origin is told to wait:
			// without backpressure it would have read gigabytes by now.
			expect(await bytesReadWhenStalled(origin.state)).toBeLessThan(64 * megabyte);

			await reader.cancel();
		});

		test('is no longer read once the client goes away, and what the origin still writes is dropped', async () => {
			const origin = endlessBody();
			let writeAfterClose: Promise<boolean> | undefined;
			const base = await listen(passThrough, (_req, res) => {
				stream.pipeline(origin.body, res, () => {});
				writeAfterClose = new Promise((resolve) => {
					// an origin that doesn't watch for 'close' and writes some more
					res.once('close', () => setTimeout(() => resolve(res.write('late chunk') && res.end() === res), 20));
				});
			});

			const response = await fetch(base);
			const reader = response.body!.getReader();
			await reader.read();
			await reader.cancel();

			await vi.waitFor(() => expect(origin.state.destroyed).toBe(true));
			expect(await writeAfterClose).toBe(true);
		});

		test('does not warn about listeners when the origin sends its response with pipeline()', async () => {
			const warnings: string[] = [];
			const onWarning = (warning: Error) => warnings.push(warning.name);
			process.on('warning', onWarning);
			try {
				const base = await listen(passThrough, (_req, res) => {
					// frameworks and logging middlewares listen for 'close' too
					res.on('close', () => {});
					stream.pipeline(stream.Readable.from(['hello']), res, () => {});
				});

				expect(await fetch(base).then((res) => res.text())).toBe('hello');
				// node emits warnings asynchronously
				await new Promise((resolve) => setImmediate(resolve));
				expect(warnings).not.toContain('MaxListenersExceededWarning');
			} finally {
				process.off('warning', onWarning);
			}
		});

		test('aborts the response when the origin destroys it midway', async () => {
			const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const base = await listen(passThrough, (_req, res) => {
					const body = new stream.Readable({ read() {} });
					body.push('partial');
					setTimeout(() => body.destroy(new Error('database connection dropped')), 20);
					// pipeline() destroys the response when its body fails
					stream.pipeline(body, res, () => {});
				});

				// the client sees an aborted response, not one that never ends
				const text = fetch(base).then((res) => res.text());
				const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('never ended')), 3000));
				await expect(Promise.race([text, timeout])).rejects.not.toThrow('never ended');
			} finally {
				consoleError.mockRestore();
			}
		});
	});

	describe('next to compression middleware', () => {
		/**
		 * Compresses text responses with gzip the way the common compression middleware for node servers does
		 * (`compression`, `@polka/compression`, which Vite's preview server uses): it patches the response, decides on the
		 * first write, holds the head back until then, and keeps the response's event listeners to itself until then, to move them to its gzip stream.
		 */
		function compression(): (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void {
			return (_req, res, next) => {
				// oxlint-disable-next-line typescript/unbound-method -- each is called with res as its `this`, like the middleware does
				const { write, end, on, writeHead } = res;
				let gzip: zlib.Gzip | undefined;
				let pendingListeners: Parameters<typeof on>[] | null = [];
				let started = false;
				const start = () => {
					if (started) return;
					started = true;
					const listeners = pendingListeners!;
					if (String(res.getHeader('content-type')).startsWith('text/') && !res.getHeader('content-encoding')) {
						res.setHeader('content-encoding', 'gzip');
						res.removeHeader('content-length');
						const compress = (gzip = zlib.createGzip());
						compress.on('data', (chunk) => write.call(res, chunk, 'binary') || compress.pause());
						on.call(res, 'drain', () => compress.resume());
						compress.on('end', () => (end as () => void).call(res));
						listeners.forEach((listener) => compress.on(...listener));
					} else {
						pendingListeners = null;
						listeners.forEach((listener) => on.apply(res, listener));
					}
					writeHead.call(res, res.statusCode);
				};
				res.writeHead = function (status: number, headers?: http.OutgoingHttpHeaders) {
					res.statusCode = status;
					for (const [name, value] of Object.entries(headers ?? {})) res.setHeader(name, value!);
					return res;
				} as typeof res.writeHead;
				res.write = function (...args: any[]) {
					start();
					return gzip ? gzip.write(args[0]) : (write as Function).apply(res, args);
				} as typeof res.write;
				res.end = function (...args: any[]) {
					start();
					if (gzip) gzip.end(...(args as [any]));
					else (end as Function).apply(res, args);
					return res;
				} as typeof res.end;
				res.on = function (...listener: Parameters<typeof on>) {
					if (!pendingListeners) on.apply(res, listener);
					else if (gzip) gzip.on(...listener);
					else pendingListeners.push(listener);
					return res;
				} as typeof res.on;
				next();
			};
		}

		/** Starts a server that runs the middlewares in order. */
		async function listenWith(
			...middlewares: ((...args: Parameters<ReturnType<typeof compression>>) => void | Promise<void>)[]
		) {
			const server = http.createServer((req, res) => {
				const run = (index: number) => void middlewares[index](req, res, () => run(index + 1));
				run(0);
			});
			servers.push(server);
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		}

		const passThrough = webToNodeMiddleware((_request, next) => next());
		const megabytes = Buffer.alloc(4 * 1024 * 1024, 'x');
		/** Sends the body in chunks with pipe(), which waits for the response's 'drain' events. */
		const pipeBody = (contentType: string) => (_req: http.IncomingMessage, res: http.ServerResponse) => {
			res.writeHead(200, { 'content-type': contentType });
			const chunks = Array.from({ length: 64 }, (_, i) => megabytes.subarray(i * 65536, (i + 1) * 65536));
			stream.Readable.from(chunks).pipe(res);
		};

		test('sends a response that compression middleware behind it compressed', async () => {
			const base = await listenWith(passThrough, compression(), pipeBody('text/plain'));

			const response = await fetch(base, { headers: { 'accept-encoding': 'gzip' } });

			expect(response.headers.get('content-encoding')).toBe('gzip');
			expect((await response.arrayBuffer()).byteLength).toBe(megabytes.length);
		});

		test('sends a big response through compression middleware in front of it', async () => {
			const base = await listenWith(compression(), passThrough, pipeBody('text/plain'));

			const response = await fetch(base, { headers: { 'accept-encoding': 'gzip' } });

			expect(response.headers.get('content-encoding')).toBe('gzip');
			expect((await response.arrayBuffer()).byteLength).toBe(megabytes.length);
		});

		test('reads a big origin response behind compression middleware before it has written anything', async () => {
			// like a rewrite that holds its output back, for which the origin has to keep writing
			const measure = webToNodeMiddleware(async (_request, next) => {
				let length = 0;
				for await (const chunk of (await next()).body!) length += chunk.length;
				return new Response(`read ${length} bytes`);
			});
			const base = await listenWith(compression(), measure, pipeBody('text/plain'));

			const response = await fetch(base, { headers: { 'accept-encoding': 'gzip' } });

			expect(await response.text()).toBe(`read ${megabytes.length} bytes`);
		});
	});
});
