import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { fetchUndecoded } from './node-fetch';

describe('fetchUndecoded()', () => {
	const servers: http.Server[] = [];

	afterEach(() => {
		for (const server of servers.splice(0)) {
			server.close();
			server.closeAllConnections();
		}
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

		expect(requestHeaders).not.toHaveProperty('x-client-hop');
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
		const origin = await listen(async (req, res) => {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk);
			received = { headers: req.headers, body: Buffer.concat(chunks) };
			res.end();
		});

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

		await expect(fetchUndecoded(new Request(`${origin}/`), { connect: 1000, idle: 50 })).rejects.toThrow(
			'The fragment endpoint timed out: GET http://127.0.0.1',
		);
	});

	test('times out an origin that stops sending the body', async () => {
		const origin = await listen((_req, res) => res.write('first chunk'));

		const response = await fetchUndecoded(new Request(`${origin}/`), { connect: 1000, idle: 50 });

		await expect(response.text()).rejects.toThrow();
	});

	test(`doesn't time out while the body isn't read, which isn't the origin's fault`, async () => {
		const origin = await listen((_req, res) => {
			res.write(Buffer.alloc(1024 * 1024));
			res.end('the end');
		});

		const response = await fetchUndecoded(new Request(`${origin}/`), { connect: 1000, idle: 50 });
		// a client that is slower than the timeout
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect((await response.text()).endsWith('the end')).toBe(true);
	});
});
