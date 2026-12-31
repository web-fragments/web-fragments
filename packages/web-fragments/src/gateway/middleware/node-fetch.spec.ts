import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { fetchUndecoded } from './node-fetch';

describe('fetchUndecoded()', () => {
	const servers: http.Server[] = [];
	const rawServers: net.Server[] = [];

	afterEach(() => {
		for (const server of servers.splice(0)) {
			server.close();
			server.closeAllConnections();
		}
		for (const server of rawServers.splice(0)) server.close();
	});

	async function listen(handler: http.RequestListener) {
		const server = http.createServer(handler);
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
		['HEAD', 200],
		['GET', 204],
		['GET', 304],
	])('reuses the connection after a %s response with status %i', async (method, status) => {
		const sockets = new Set<unknown>();
		const origin = await listen((req, res) => {
			sockets.add(req.socket);
			// without a length, a server closes the connection after its response to a HEAD request
			res.writeHead(status, method === 'HEAD' ? { 'content-length': 5 } : {}).end();
		});

		for (let i = 0; i < 3; i++) {
			expect((await fetchUndecoded(new Request(`${origin}/`, { method }))).status).toBe(status);
			// the connection goes back to the pool once the response has ended
			await new Promise((resolve) => setTimeout(resolve, 20));
		}

		expect(sockets.size).toBe(1);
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
				headers: { connection: 'x-client-hop', 'x-client-hop': '1', te: 'trailers', upgrade: 'h2c', 'x-kept': '1' },
			}),
		);

		// a client doesn't get to remove headers by listing them, since it could list the ones that the gateway added
		expect(requestHeaders['x-client-hop']).toBe('1');
		expect(requestHeaders).not.toHaveProperty('te');
		expect(requestHeaders).not.toHaveProperty('upgrade');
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

	/** An origin that answers with these exact bytes, and records the ones it gets. */
	async function listenRaw(reply: string) {
		const received: string[] = [];
		const server = net.createServer((socket) => {
			socket.on('error', () => {});
			socket.on('data', (data) => {
				received.push(data.toString('latin1'));
				socket.write(reply, 'latin1');
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		rawServers.push(server);
		return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
	}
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

		await expect(fetchUndecoded(new Request(`${origin}/`))).rejects.toThrow('socket hang up');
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

		await expect(fetchUndecoded(new Request(`${origin}/`), { timeouts: { connect: 1000, idle: 50 } })).rejects.toThrow(
			'The fragment endpoint timed out: GET http://127.0.0.1',
		);
	});

	test('times out an origin that stops sending the body', async () => {
		const origin = await listen((_req, res) => res.write('first chunk'));

		const response = await fetchUndecoded(new Request(`${origin}/`), { timeouts: { connect: 1000, idle: 50 } });

		await expect(response.text()).rejects.toThrow();
	});

	test(`doesn't time out while the body isn't read, which isn't the origin's fault`, async () => {
		const origin = await listen((_req, res) => {
			res.write(Buffer.alloc(1024 * 1024));
			res.end('the end');
		});

		const response = await fetchUndecoded(new Request(`${origin}/`), { timeouts: { connect: 1000, idle: 50 } });
		// a client that is slower than the timeout
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect((await response.text()).endsWith('the end')).toBe(true);
	});

	test('times out an origin that stops sending the body after the client caught up with it', async () => {
		const origin = await listen((_req, res) => res.write(Buffer.alloc(1024 * 1024)));

		const response = await fetchUndecoded(new Request(`${origin}/`), { timeouts: { connect: 1000, idle: 50 } });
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
		const options = { timeouts: { connect: 1000, idle: 50 } };

		// the first request pauses and re-arms the timer, and gives its connection back to the agent
		const first = await fetchUndecoded(new Request(`${origin}/`), options);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect((await first.text()).endsWith('the end')).toBe(true);

		await expect(fetchUndecoded(new Request(`${origin}/`), options)).rejects.toThrow(
			'The fragment endpoint timed out: GET http://127.0.0.1',
		);
	});
});
