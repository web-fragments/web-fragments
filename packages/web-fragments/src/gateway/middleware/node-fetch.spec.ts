import http from 'node:http';
import net from 'node:net';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { fetchUndecoded as fetchUndecodedWithState } from './node-fetch';
import { webToNodeMiddleware } from './web-to-node-adapter';

const fetchUndecoded = async (request: Request) => (await fetchUndecodedWithState(request)).response;

type Dispatch = (options: Record<string, unknown>, handler: object) => boolean;
type Dispatcher = { dispatch: Dispatch; compose(interceptor: (dispatch: Dispatch) => Dispatch): Dispatcher };

const DISPATCHER_SYMBOLS = ['undici.globalDispatcher.1', 'undici.globalDispatcher.2'].map((name) => Symbol.for(name));
const globals = globalThis as unknown as Record<symbol, Dispatcher | undefined>;

/** Does what `setGlobalDispatcher()` of the undici package does, until the end of the test. */
async function interceptGlobalDispatcher(interceptor: (dispatch: Dispatch) => Dispatch) {
	await fetch('data:,'); // Node.js creates the global dispatcher for the first request
	for (const symbol of DISPATCHER_SYMBOLS) {
		const original = globals[symbol];
		if (!original) continue;
		globals[symbol] = original.compose(interceptor);
		onTestFinished(() => void (globals[symbol] = original));
	}
}

/** Shortens the 300 seconds that undici waits for an origin that sends nothing. */
const setIdleTimeout = (timeout: number) =>
	interceptGlobalDispatcher(
		(dispatch) => (options, handler) =>
			dispatch({ ...options, headersTimeout: timeout, bodyTimeout: timeout }, handler),
	);

function exposeGarbageCollector() {
	v8.setFlagsFromString('--expose-gc');
	return vm.runInNewContext('gc') as () => void;
}

const streamOf = (text: string) => new Response(text).body!;

describe('fetchUndecoded()', () => {
	const servers: http.Server[] = [];
	const rawServers: net.Server[] = [];
	const openSockets = new Set<net.Socket>();

	afterEach(() => {
		for (const server of servers.splice(0)) {
			server.close();
			server.closeAllConnections();
		}
		for (const server of rawServers.splice(0)) server.close();
		for (const socket of openSockets) socket.destroy();
	});

	async function listen(handler: http.RequestListener) {
		const server = http.createServer(handler);
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	}

	/** An origin that answers with these exact bytes, and records the ones it gets. */
	async function listenRaw(reply: string, { end = false } = {}) {
		const received: string[] = [];
		const server = net.createServer((socket) => {
			openSockets.add(socket);
			socket.on('close', () => openSockets.delete(socket));
			socket.on('error', () => {});
			socket.on('data', (data) => {
				received.push(data.toString('latin1'));
				socket.write(reply, 'latin1');
				if (end) socket.end();
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		rawServers.push(server);
		return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
	}

	test('resolves with the body and the headers as the origin sent them', async () => {
		const bytes = zlib.gzipSync('hello '.repeat(100));
		const origin = await listen((_req, res) => {
			res.writeHead(200, 'Fine', {
				'content-type': 'text/plain',
				'content-encoding': 'gzip',
				'content-length': bytes.length,
				etag: '"v1"',
			});
			res.end(bytes);
		});

		const response = await fetchUndecoded(new Request(`${origin}/`));

		expect(response.status).toBe(200);
		expect(response.statusText).toBe('Fine');
		expect(response.headers.get('content-encoding')).toBe('gzip');
		expect(response.headers.get('content-length')).toBe(String(bytes.length));
		expect(response.headers.get('etag')).toBe('"v1"');
		expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
	});

	test('sends the method, the path and the headers, and addresses the origin by its own host', async () => {
		let seen!: { method?: string; url?: string; headers: http.IncomingHttpHeaders };
		const origin = await listen((req, res) => {
			seen = { method: req.method, url: req.url, headers: req.headers };
			res.end();
		});

		await fetchUndecoded(
			new Request(`${origin}/some/path?query=1`, {
				method: 'DELETE',
				headers: { host: 'gateway.example', cookie: 'a=1; b=2', 'accept-encoding': 'zstd', 'x-custom': 'yes' },
			}),
		);

		expect(seen.method).toBe('DELETE');
		expect(seen.url).toBe('/some/path?query=1');
		expect(seen.headers).toMatchObject({
			host: new URL(origin).host,
			cookie: 'a=1; b=2',
			'accept-encoding': 'zstd',
			'x-custom': 'yes',
		});
	});

	test.each([
		['GET', 204],
		['GET', 304],
	])('reuses the connection after a %s response with status %i', async (method, status) => {
		const sockets = new Set<unknown>();
		const origin = await listen((req, res) => {
			sockets.add(req.socket);
			res.writeHead(status).end();
		});

		for (let i = 0; i < 3; i++) {
			expect((await fetchUndecoded(new Request(`${origin}/`, { method }))).status).toBe(status);
			// the connection goes back to the pool once the response has ended
			await new Promise((resolve) => setTimeout(resolve, 20));
		}

		expect(sockets.size).toBe(1);
	});

	test.each([204, 304])(`lets go of the connection after a %i that announces a body`, async (status) => {
		// a 304 may have the Content-Length of the full response
		const responseHead = `HTTP/1.1 ${status} -\r\ncontent-length: 1234\r\n\r\n`;
		const { origin } = await listenRaw(responseHead);
		const { signal } = new AbortController();
		const removed = vi.spyOn(signal, 'removeEventListener');

		for (let i = 0; i < 20; i++) {
			const { response } = await fetchUndecodedWithState(new Request(`${origin}/`), { signal });
			expect(response.status).toBe(status);
			expect(response.headers.get('content-length')).toBe('1234');
		}

		expect(removed).toHaveBeenCalled();
		// undici 6 opens spare connections after it closed one
		await vi.waitFor(() => expect(openSockets.size).toBeLessThan(10));
	});

	test.each([407, 421])('passes on a response with status %i, and sends the request once', async (status) => {
		let requests = 0;
		const origin = await listen((_req, res) => {
			requests++;
			res.writeHead(status, 'As sent', { 'web-fragments-status': '200' }).end('details');
		});

		const response = await fetchUndecoded(new Request(`${origin}/`, { method: 'DELETE' }));

		expect([response.status, response.statusText, await response.text()]).toEqual([status, 'As sent', 'details']);
		expect(response.headers.has('web-fragments-status')).toBe(false);
		expect(requests).toBe(1);
	});

	test(`doesn't forward hop-by-hop headers in either direction`, async () => {
		let requestHeaders!: http.IncomingHttpHeaders;
		const origin = await listen((req, res) => {
			requestHeaders = req.headers;
			res.writeHead(200, {
				connection: 'keep-alive, x-per-hop',
				'keep-alive': 'timeout=5',
				'x-per-hop': '1',
				'x-kept': '1',
			});
			res.end('ok');
		});

		const response = await fetchUndecoded(
			new Request(`${origin}/`, {
				headers: {
					connection: 'x-client-hop',
					'x-client-hop': '1',
					te: 'trailers',
					upgrade: 'h2c',
					// breaks all requests on an HTTP/2 connection, also those of other clients
					'http2-settings': 'settings',
					'x-kept': '1',
				},
			}),
		);

		// a client doesn't get to remove headers by listing them, since it could list the ones that the gateway added
		expect(requestHeaders['x-client-hop']).toBe('1');
		expect(requestHeaders).not.toHaveProperty('te');
		expect(requestHeaders).not.toHaveProperty('upgrade');
		expect(requestHeaders).not.toHaveProperty('http2-settings');
		expect(requestHeaders['x-kept']).toBe('1');
		expect([...response.headers.keys()].sort()).toEqual(['date', 'x-kept']);
		expect(await response.text()).toBe('ok');
	});

	test('keeps repeated Set-Cookie headers apart', async () => {
		const origin = await listen((_req, res) => {
			res.setHeader('set-cookie', ['a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT', 'b=2']);
			res.end();
		});

		const response = await fetchUndecoded(new Request(`${origin}/`));

		expect(response.headers.getSetCookie()).toEqual(['a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT', 'b=2']);
	});

	test(`doesn't follow redirects`, async () => {
		const origin = await listen((_req, res) => {
			res.writeHead(302, { location: '/elsewhere' }).end();
		});

		const response = await fetchUndecoded(new Request(`${origin}/`));

		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('/elsewhere');
	});

	test.each([
		['HEAD', 200],
		['GET', 204],
		['GET', 304],
	])('resolves a %s request answered with a %i without a body', async (method, status) => {
		const origin = await listen((_req, res) => {
			res.writeHead(status, { 'content-encoding': 'gzip', etag: '"v1"' }).end();
		});

		const response = await fetchUndecoded(new Request(`${origin}/`, { method }));

		expect(response.status).toBe(status);
		expect(response.body).toBeNull();
		expect(response.headers.get('content-encoding')).toBe('gzip');
	});

	test(`doesn't follow redirects of an upload`, async () => {
		const origin = await listen((req, res) => {
			req.resume().on('end', () => {
				res.writeHead(303, { location: '/thanks', 'set-cookie': ['a=1', 'b=2'] }).end('moved');
			});
		});

		const response = await fetchUndecoded(
			new Request(`${origin}/`, { method: 'POST', body: streamOf('hello'), duplex: 'half' } as RequestInit),
		);

		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe('/thanks');
		expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
		expect([...response.headers.keys()].filter((name) => name.startsWith('web-fragments'))).toEqual([]);
		expect(await response.text()).toBe('moved');
	});

	test(`doesn't keep an upload in memory`, async () => {
		const collectGarbage = exposeGarbageCollector();
		const origin = await listen((req, res) => void req.resume().on('end', () => res.end()));
		const chunks = 50;
		let sent = 0;
		let highest = 0;
		const before = process.memoryUsage().arrayBuffers;
		const body = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					if (sent++ === chunks) return controller.close();
					controller.enqueue(new Uint8Array(1_000_000));
					await new Promise((resolve) => setImmediate(resolve));
					if (sent % 10 !== 0) return;
					collectGarbage();
					highest = Math.max(highest, process.memoryUsage().arrayBuffers - before);
				},
			},
			{ highWaterMark: 0 },
		);

		await fetchUndecoded(new Request(`${origin}/`, { method: 'POST', body, duplex: 'half' } as RequestInit));

		expect(sent).toBe(chunks + 1);
		expect(highest).toBeLessThan(25_000_000);
	});

	test.each(['answers an upload before it has read it', 'can not be reached'])(
		'lets the client use its connection again when the origin %s',
		async (problem) => {
			const origin = await listen((_req, res) => res.writeHead(413).end('too large'));
			if (problem === 'can not be reached') servers[0].close();
			const middleware = webToNodeMiddleware(async (request) => {
				if (!request.body) return new Response('next');
				return fetchUndecoded(new Request(origin, request)).catch(() => new Response(null, { status: 502 }));
			});
			const gateway = await listen((req, res) => void middleware(req, res, () => res.end()));
			const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
			onTestFinished(() => agent.destroy());
			const send = (method: string, body?: Buffer) =>
				new Promise<number>((resolve, reject) => {
					const request = http.request(gateway, { method, agent }, (response) => {
						response.resume().on('end', () => resolve(response.statusCode!));
					});
					request.on('error', reject).end(body);
				});

			expect(await send('POST', Buffer.alloc(5_000_000))).toBe(problem === 'can not be reached' ? 502 : 413);
			expect(await send('GET')).toBe(200);
		},
	);

	test('cancels the request body when the origin can not be reached', async () => {
		const origin = await listen(() => {});
		servers[0].close();
		let cancelled = false;
		const body = new ReadableStream({ cancel: () => void (cancelled = true) }, { highWaterMark: 0 });

		const response = fetchUndecoded(new Request(`${origin}/`, { method: 'POST', body, duplex: 'half' } as RequestInit));

		await expect(response).rejects.toThrow('fetch failed');
		expect(cancelled).toBe(true);
	});

	test('streams the request body, with its headers', async () => {
		const body = zlib.gzipSync('request body '.repeat(1000));
		let received!: { headers: http.IncomingHttpHeaders; body: Buffer };
		const origin = await listen(
			(req, res) =>
				void (async () => {
					const chunks: Buffer[] = [];
					for await (const chunk of req) chunks.push(chunk);
					received = { headers: req.headers, body: Buffer.concat(chunks) };
					res.end();
				})(),
		);

		await fetchUndecoded(
			new Request(`${origin}/`, {
				method: 'POST',
				headers: { 'content-encoding': 'gzip', 'content-length': String(body.length) },
				body: new Blob([new Uint8Array(body)]).stream(),
				duplex: 'half',
			} as RequestInit),
		);

		expect(received.headers['content-encoding']).toBe('gzip');
		expect(received.headers['content-length']).toBe(String(body.length));
		expect(received.body.equals(body)).toBe(true);
	});

	const OK = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';

	test.each([
		// a body that isn't framed is taken for the next request on the connection
		['DELETE', 'hello', {}, 'transfer-encoding: chunked', '5\r\nhello\r\n0\r\n\r\n'],
		['OPTIONS', 'hello', {}, 'transfer-encoding: chunked', '5\r\nhello\r\n0\r\n\r\n'],
		['POST', 'hello', {}, 'transfer-encoding: chunked', '5\r\nhello\r\n0\r\n\r\n'],
		['POST', 'hello', { 'content-length': '5' }, 'content-length: 5', 'hello'],
		['POST', 'hello', { 'content-length': '5', connection: 'content-length' }, 'content-length: 5', 'hello'],
		// a length without a body makes the origin take the next request for it
		['GET', null, { 'content-length': '40' }, '', ''],
		['HEAD', null, { 'content-length': '40' }, '', ''],
		['DELETE', null, {}, '', ''],
		['OPTIONS', null, {}, '', ''],
	])('frames a %s request with the body %j and the headers %j', async (method, body, headers, framing, sent) => {
		const { origin, received } = await listenRaw(OK);

		await fetchUndecoded(
			new Request(`${origin}/`, {
				method,
				headers: headers as Record<string, string>,
				body: body && new Blob([body]).stream(),
				duplex: 'half',
			} as RequestInit),
		);

		const request = received.join('');
		const head = request.slice(0, request.indexOf('\r\n\r\n'));
		expect((head.match(/(content-length|transfer-encoding): .*/gi) ?? []).join('\n').toLowerCase()).toBe(framing);
		expect(request.slice(head.length + 4)).toBe(sent);
	});

	test.each(['3', '9'])('rejects a request with 5 bytes of body and a Content-Length of %s', async (length) => {
		const { origin } = await listenRaw('');

		await expect(
			fetchUndecoded(
				new Request(`${origin}/`, {
					method: 'POST',
					headers: { 'content-length': length },
					body: new Blob(['hello']).stream(),
					duplex: 'half',
				} as RequestInit),
			),
		).rejects.toThrow(`doesn't match its Content-Length of ${length}`);
	});

	test.each([
		['a status that a Response rejects', 'HTTP/1.1 999 Odd\r\nContent-Length: 0\r\n\r\n'],
		['a 101', 'HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n'],
	])('rejects when the origin answers with %s', async (_description, reply) => {
		const { origin } = await listenRaw(reply);

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toThrow();
	});

	test.each([
		['an invalid name in its Connection header', OK.replace('\r\n', '\r\nConnection: keep-alive; timeout=5\r\n')],
		['a control character in its reason phrase', OK.replace('OK', 'O\x01K')],
	])('accepts a response with %s', async (_description, reply) => {
		const { origin } = await listenRaw(reply);

		const response = await fetchUndecoded(new Request(`${origin}/`));

		expect(response.status).toBe(200);
		expect(await response.text()).toBe('ok');
	});

	test('repeats a GET request once when the origin closed the connection that it reuses', async () => {
		let requests = 0;
		const origin = await listen((req, res) => {
			// the first request leaves an idle connection behind, and the second one finds it closed
			if (++requests === 2) return void req.socket.destroy();
			res.end(`answer ${requests}`);
		});

		expect(await (await fetchUndecoded(new Request(`${origin}/`))).text()).toBe('answer 1');
		await new Promise((resolve) => setTimeout(resolve, 20)); // the connection goes back to the pool
		expect(await (await fetchUndecoded(new Request(`${origin}/`))).text()).toBe('answer 3');
	});

	test('does not repeat a GET request once a part of its response arrived', async () => {
		const { origin, received } = await listenRaw('HTTP/1.1 200 OK\r\nx-a', { end: true });

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toThrow('fetch failed');
		expect(received.length).toBe(1);
	});

	test('does not repeat a POST request', async () => {
		let requests = 0;
		const origin = await listen((req, res) => {
			if (++requests === 2) return void req.socket.destroy();
			res.end('ok');
		});

		await (await fetchUndecoded(new Request(`${origin}/`))).text();
		await new Promise((resolve) => setTimeout(resolve, 20));
		await expect(fetchUndecoded(new Request(`${origin}/`, { method: 'POST', body: 'x' }))).rejects.toThrow();
		expect(requests).toBe(2);
	});

	test('rejects when the origin can not be reached', async () => {
		const origin = await listen((req) => req.socket.destroy());

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toMatchObject({
			message: 'fetch failed',
			cause: { message: 'other side closed' },
		});
	});

	test('aborts the request to the origin when the response body is cancelled', async () => {
		let closed!: () => void;
		const originClosed = new Promise<void>((resolve) => (closed = resolve));
		const origin = await listen((_req, res) => {
			res.on('close', closed);
			res.write('first chunk');
		});

		const response = await fetchUndecoded(new Request(`${origin}/`));
		const reader = response.body!.getReader();
		expect(Buffer.from((await reader.read()).value!).toString()).toBe('first chunk');
		await reader.cancel();

		await originClosed;
	});

	test(`aborts the request to the origin when the request's signal is aborted`, async () => {
		const abortController = new AbortController();
		const origin = await listen(() => abortController.abort(new Error('the client went away')));

		await expect(fetchUndecoded(new Request(`${origin}/`, { signal: abortController.signal }))).rejects.toThrow();
	});

	test('reads the response body only as fast as it is consumed', async () => {
		let written = 0;
		let waitingForDrain = false;
		const origin = await listen((_req, res) => {
			const chunk = Buffer.alloc(64 * 1024);
			const write = () => {
				while (res.write(chunk)) written += chunk.length;
				written += chunk.length;
				waitingForDrain = true;
				res.once('drain', () => {
					waitingForDrain = false;
					write();
				});
			};
			write();
		});

		const response = await fetchUndecoded(new Request(`${origin}/`));
		const reader = response.body!.getReader();
		await reader.read();
		// nobody reads on, so the buffers in between fill up, and then the origin has to wait
		let writtenBefore = -1;
		while (written !== writtenBefore) {
			writtenBefore = written;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		expect(waitingForDrain).toBe(true);
		expect(written).toBeLessThan(32 * 1024 * 1024);

		await reader.cancel();
	});

	test('times out an origin that never answers', async () => {
		const origin = await listen(() => {});

		await setIdleTimeout(50);

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toMatchObject({
			cause: { code: 'UND_ERR_HEADERS_TIMEOUT' },
		});
	});

	test('times out an origin that stops sending the body', async () => {
		const origin = await listen((_req, res) => res.write('first chunk'));

		await setIdleTimeout(50);

		const response = await fetchUndecoded(new Request(`${origin}/`));

		await expect(response.text()).rejects.toThrow();
	});

	test(`doesn't time out while the body isn't read, which isn't the origin's fault`, async () => {
		const origin = await listen((_req, res) => {
			res.write(Buffer.alloc(1024 * 1024));
			res.end('the end');
		});

		await setIdleTimeout(50);

		const response = await fetchUndecoded(new Request(`${origin}/`));
		// a client that is slower than the timeout
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect((await response.text()).endsWith('the end')).toBe(true);
	});

	test('times out an origin that stops sending the body after the client caught up with it', async () => {
		const origin = await listen((_req, res) => res.write(Buffer.alloc(1024 * 1024)));

		await setIdleTimeout(50);

		const response = await fetchUndecoded(new Request(`${origin}/`));
		// a client that is slower than the timeout, and then reads everything the origin sent
		await new Promise((resolve) => setTimeout(resolve, 200));
		const reader = response.body!.getReader();
		const read = (async () => {
			while (!(await reader.read()).done);
		})();

		await expect(read).rejects.toThrow();
	});

	test('times out a request whose response is slow to start after a slow client, more than once', async () => {
		let requests = 0;
		const origin = await listen((_req, res) => {
			if (++requests > 1) return; // the second request never gets an answer
			res.write(Buffer.alloc(1024 * 1024));
			res.end('the end');
		});
		await setIdleTimeout(50);

		// the first request pauses and re-arms the timer, and gives its connection back to the agent
		const first = await fetchUndecoded(new Request(`${origin}/`));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect((await first.text()).endsWith('the end')).toBe(true);

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toMatchObject({
			cause: { code: 'UND_ERR_HEADERS_TIMEOUT' },
		});
	});

	describe('the global dispatcher', () => {
		const gzipped = zlib.gzipSync('hello');
		const serveGzip: http.RequestListener = (_req, res) =>
			res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipped);

		test('sends the request, and only the headers of the gateway', async () => {
			const rawHeaders: string[] = [];
			const origin = await listen((req, res) => {
				rawHeaders.push(...req.rawHeaders.filter((_, i) => i % 2 === 0));
				serveGzip(req, res);
			});
			const urls: unknown[] = [];
			await interceptGlobalDispatcher((dispatch) => (options, handler) => {
				urls.push(`${options.origin as string}${options.path as string}`);
				return dispatch(options, handler);
			});

			const { response, bodyState } = await fetchUndecodedWithState(
				new Request(`${origin}/page`, { headers: { 'x-custom': '1' } }),
			);

			expect(urls).toEqual([`${origin}/page`]);
			expect(rawHeaders.map((name) => name.toLowerCase()).sort()).toEqual(['connection', 'host', 'x-custom']);
			expect(bodyState).toBe('encoded');
			expect(Buffer.from(await response.arrayBuffer()).equals(gzipped)).toBe(true);
		});

		test('can send the request to another address, like the internal hosts of a platform', async () => {
			const origin = await listen(serveGzip);
			await interceptGlobalDispatcher((dispatch) => (options, handler) => dispatch({ ...options, origin }, handler));

			const response = await fetchUndecoded(new Request('http://cart.internal.test/'));

			expect(response.headers.get('content-encoding')).toBe('gzip');
			expect(Buffer.from(await response.arrayBuffer()).equals(gzipped)).toBe(true);
		});

		test('sends browser headers as they are, also those that fetch() sets itself', async () => {
			const headers = {
				accept: 'text/html',
				'accept-encoding': 'gzip, br',
				'accept-language': '*',
				'if-none-match': '"v1"',
				range: 'bytes=0-9',
				'sec-fetch-mode': 'navigate',
				'user-agent': 'node',
			};
			let received!: http.IncomingHttpHeaders;
			const origin = await listen((req, res) => {
				received = req.headers;
				res.end();
			});

			await fetchUndecoded(new Request(`${origin}/`, { headers }));

			expect(received).toEqual({ ...headers, host: new URL(origin).host, connection: 'keep-alive' });
		});

		// later versions have another interface, which doesn't need this
		test.skipIf(!process.versions.node.startsWith('22.'))(
			'keeps the values of a repeated header apart if an interceptor of undici 7 put them into an array',
			async () => {
				const origin = await listen((_req, res) => res.end());
				const cookies = [Buffer.from('set-cookie'), [Buffer.from('a=1'), Buffer.from('b=2')]];
				await interceptGlobalDispatcher((dispatch) => (options, handler) => {
					const methods = handler as Record<string, (...args: unknown[]) => unknown>;
					const { onHeaders } = methods;
					methods.onHeaders = (status, _headers, ...rest) => onHeaders.call(handler, status, cookies, ...rest);
					return dispatch(options, handler);
				});

				const response = await fetchUndecoded(new Request(`${origin}/`));

				expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
			},
		);

		test(`doesn't ask an https origin for an encoding that the client didn't ask for`, async () => {
			let received!: http.IncomingHttpHeaders;
			const origin = await listen((req, res) => {
				received = req.headers;
				res.end();
			});
			// fetch() adds another Accept-Encoding for https. The rest of the way doesn't need a certificate.
			await interceptGlobalDispatcher((dispatch) => (options, handler) => dispatch({ ...options, origin }, handler));

			await fetchUndecoded(new Request('https://cart.test/'));

			expect(received).toEqual({ host: new URL(origin).host, connection: 'keep-alive' });
		});

		test('can replace the methods of the handler', async () => {
			const origin = await listen(serveGzip);
			const statuses: unknown[] = [];
			await interceptGlobalDispatcher((dispatch) => (options, handler) => {
				const methods = handler as Record<string, (...args: unknown[]) => unknown>;
				for (const [name, position] of [
					['onHeaders', 0],
					['onResponseStart', 1],
				] as const) {
					const original = methods[name];
					if (!original) continue;
					methods[name] = (...args) => {
						statuses.push(args[position]);
						return original.apply(handler, args);
					};
				}
				return dispatch(options, handler);
			});

			const response = await fetchUndecoded(new Request(`${origin}/`));

			expect(statuses).toEqual([200]);
			expect(response.headers.get('content-encoding')).toBe('gzip');
		});

		test('can be missing, and then the response says that fetch() decoded it', async () => {
			const origin = await listen(serveGzip);
			await fetch('data:,');
			const saved = DISPATCHER_SYMBOLS.map((symbol) => Object.getOwnPropertyDescriptor(globalThis, symbol));
			// a future version of Node.js that keeps the dispatcher somewhere else
			const realFor = Symbol.for;
			vi.spyOn(Symbol, 'for').mockImplementation((name) => realFor.call(Symbol, name.replace('undici.', 'renamed.')));
			onTestFinished(() => void vi.restoreAllMocks());

			const { response, bodyState } = await fetchUndecodedWithState(new Request(`${origin}/`));

			expect(saved.some(Boolean)).toBe(true);
			expect(bodyState).toBe('decoded');
			expect(await response.text()).toBe('hello');
		});
	});

	describe('a function that replaced fetch()', () => {
		const gzipped = zlib.gzipSync('hello');
		const realFetch = globalThis.fetch;

		function replaceFetch(replacement: typeof fetch) {
			globalThis.fetch = replacement;
			onTestFinished(() => void (globalThis.fetch = realFetch));
		}

		test('can cache and share responses', async () => {
			let requests = 0;
			const origin = await listen((_req, res) => {
				requests++;
				res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipped);
			});
			let cached: Promise<Response> | undefined;
			replaceFetch(async (...args) => {
				cached ??= realFetch(...args);
				return (await cached).clone();
			});

			for (let i = 0; i < 3; i++) {
				const { response, bodyState } = await fetchUndecodedWithState(new Request(`${origin}/`));
				expect(bodyState).toBe('encoded');
				expect([...response.headers.keys()].filter((name) => name.startsWith('web-fragments'))).toEqual([]);
				expect(response.headers.get('content-encoding')).toBe('gzip');
				expect(Buffer.from(await response.arrayBuffer()).equals(gzipped)).toBe(true);
			}
			expect(requests).toBe(1);
		});

		test('can change the request headers', async () => {
			let received!: http.IncomingHttpHeaders;
			const origin = await listen((req, res) => {
				received = req.headers;
				res.end();
			});
			replaceFetch((input, init) => {
				const headers = new Headers(init?.headers);
				headers.set('authorization', 'Bearer service');
				headers.set('traceparent', '00-new');
				headers.delete('cookie');
				return realFetch(input, { ...init, headers });
			});

			await fetchUndecoded(new Request(`${origin}/`, { headers: { cookie: 'a=1', traceparent: '00-client' } }));

			expect(received).toEqual({
				host: new URL(origin).host,
				connection: 'keep-alive',
				authorization: 'Bearer service',
				traceparent: '00-new',
			});
		});
	});

	test('sends the headers that a replaced fetch() sets, also if fetch() would add the same', async () => {
		let received!: http.IncomingHttpHeaders;
		const origin = await listen((req, res) => {
			received = req.headers;
			res.end();
		});
		const realFetch = globalThis.fetch;
		onTestFinished(() => void (globalThis.fetch = realFetch));
		globalThis.fetch = (input, init) => {
			const headers = new Headers(init?.headers);
			headers.set('accept-encoding', 'identity');
			headers.set('cache-control', 'no-cache');
			headers.delete('user-agent');
			return realFetch(input, { ...init, headers });
		};

		await fetchUndecoded(
			new Request(`${origin}/`, {
				headers: { 'accept-encoding': 'gzip', 'cache-control': 'max-age=0', 'user-agent': 'client' },
			}),
		);

		expect(received).toMatchObject({ 'accept-encoding': 'identity', 'cache-control': 'no-cache' });
		expect(received['user-agent']).not.toBe('client');
	});

	test('goes through a mock of fetch()', async () => {
		const mock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response('mocked', { headers: { 'x-mock': '1' } }));
		onTestFinished(() => void vi.restoreAllMocks());

		const { response, bodyState } = await fetchUndecodedWithState(new Request('http://cart.test/page'));

		expect(mock.mock.calls[0][0]).toBe('http://cart.test/page');
		expect(bodyState).toBe('unknown');
		expect(response.headers.get('x-mock')).toBe('1');
		expect(await response.text()).toBe('mocked');
	});

	test('holds on to nothing once the response has ended', async () => {
		const collectGarbage = exposeGarbageCollector();
		const origin = await listen((_req, res) => res.end('ok'));
		const requests: WeakRef<Request>[] = [];
		const send = async () => {
			const request = new Request(`${origin}/`);
			requests.push(new WeakRef(request));
			await (await fetchUndecoded(request)).text();
		};
		for (let i = 0; i < 20; i++) await send();

		await vi.waitFor(() => {
			collectGarbage();
			// undici keeps the last request of a connection
			expect(requests.filter((request) => request.deref()).length).toBeLessThan(5);
		});
	});

	test('stops following the signal once the response has ended', async () => {
		const origin = await listen((_req, res) => res.end('ok'));
		const { signal } = new AbortController();
		const added = vi.spyOn(signal, 'addEventListener');
		const removed = vi.spyOn(signal, 'removeEventListener');

		const { response } = await fetchUndecodedWithState(new Request(`${origin}/`), { signal });
		await response.text();

		expect(added).toHaveBeenCalledTimes(1);
		expect(removed.mock.calls[0].slice(0, 2)).toEqual(added.mock.calls[0].slice(0, 2));
	});
});
