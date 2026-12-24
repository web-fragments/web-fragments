import http from 'node:http';
import stream from 'node:stream';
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

		// the client sees an aborted response, not a hung or crashed gateway
		await expect(fetch(base).then((res) => res.text())).rejects.toThrow();

		// the same gateway still serves the next request
		expect(await fetch(base).then((res) => res.text())).toBe('ok');
	});

	describe('an origin response that the web middleware passes on', () => {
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
});
