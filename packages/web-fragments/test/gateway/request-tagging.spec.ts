import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import v8 from 'node:v8';
import vm from 'node:vm';
import connect from 'connect';
import { WebSocket, WebSocketServer } from 'ws';
import { FragmentGateway, type FragmentConfig } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

/** Runs a real gateway in front of two real fragment servers. All of them, and the host, have a WebSocket at /updates. */

// see collectGarbage() in compression.spec.ts
v8.setFlagsFromString('--expose-gc');
const collectGarbage = async () => {
	for (let i = 0; i < 2; i++) {
		vm.runInNewContext('gc')();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
};

const servers: http.Server[] = [];
async function listen(server: http.Server): Promise<string> {
	servers.push(server);
	await once(server.listen(0, '127.0.0.1'), 'listening');
	return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json = (response: http.ServerResponse, body: unknown) =>
	response.setHeader('content-type', 'application/json').end(JSON.stringify(body));

function readBody(request: http.IncomingMessage): Promise<string> {
	return new Promise((resolve) => {
		let body = '';
		request.on('data', (chunk) => (body += chunk));
		request.on('end', () => resolve(body));
	});
}

const sockets = new Set<net.Socket>();

function createFragmentServer(name: string) {
	const answer = async (request: http.IncomingMessage, response: http.ServerResponse) => {
		if (request.url?.startsWith('/stream')) {
			// an EventSource response that stays open, or that hasn't started yet
			if (request.url === '/stream?started')
				response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
			return server.emit('stream', response);
		}
		if (request.url === '/redirect') return response.writeHead(302, { location: '/moved?a=1' }).end();
		if (request.url === '/redirect-public')
			return response.writeHead(302, { location: 'https://public.example/moved?a=1' }).end();
		if (request.url === '/redirect-away')
			return response.writeHead(302, { location: 'https://other.example/moved' }).end();
		if (request.url === '/page')
			return response.setHeader('content-type', 'text/html').end(`<html><body>${name}</body></html>`);
		json(response, { name, url: request.url, headers: request.headers, body: await readBody(request) });
	};
	const server = http.createServer((request, response) => void answer(request, response));
	const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] });
	server.on('upgrade', (request, socket, head) => {
		sockets.add(socket as net.Socket);
		socket.on('error', () => {});
		switch (request.url) {
			case '/refuse':
				socket.end(
					'HTTP/1.1 403 Forbidden\r\nX-Reason: no\r\nTransfer-Encoding: chunked\r\n\r\n7\r\ndenied!\r\n0\r\n\r\n',
				);
				return;
			case '/redirect':
				socket.end('HTTP/1.1 302 Found\r\nLocation: /moved?a=1\r\nContent-Length: 0\r\n\r\n');
				return;
			case '/redirect-public':
				socket.end('HTTP/1.1 302 Found\r\nLocation: https://public.example/moved\r\nContent-Length: 0\r\n\r\n');
				return;
			case '/never':
				server.emit('never', socket);
				return;
		}
		wss.handleUpgrade(request, socket, head, (ws) => {
			ws.send(JSON.stringify({ name, url: request.url, headers: request.headers }));
			ws.on('message', (data, isBinary) => {
				if ((data as Buffer).toString() === 'close me') {
					// the last message and the close frame have to arrive
					ws.send('x'.repeat(1_000_000));
					return ws.close(4001, 'bye');
				}
				ws.send(data, { binary: isBinary });
			});
		});
	});
	return server;
}

let host: string;
let cartServer: http.Server;
let gateway: FragmentGateway;
let resolveSlow: () => void;

beforeAll(async () => {
	// setup.ts replaces fetch() with a mock; these tests use the network
	vi.stubGlobal('fetch', (fetch as unknown as { unpatchedFetch: typeof fetch }).unpatchedFetch);

	cartServer = createFragmentServer('cart');
	const cartHost = await listen(cartServer);
	const chatHost = await listen(createFragmentServer('chat'));
	// a port that nothing listens on
	const closed = http.createServer();
	const closedHost = await listen(closed);
	closed.close();

	gateway = new FragmentGateway();
	const register = (fragmentId: string, endpoint: FragmentConfig['endpoint'], requestTagging?: 'path' | 'query') =>
		gateway.registerFragment({
			fragmentId,
			endpoint,
			requestTagging,
			routePatterns: [`/${fragmentId}/:_*`, ...(fragmentId === 'cart' ? ['/__wf/matched-by-cart/:_*'] : []), '/page'],
		});
	register('cart', `http://${cartHost}`, 'path');
	register('chat', `http://${chatHost}`, 'query');
	register('default', `http://${cartHost}`);
	register('down', `http://${closedHost}`, 'path');
	register('no-endpoint', undefined as unknown as string, 'path');
	register('relative', '/fragments/relative', 'path');
	gateway.registerFragment({
		fragmentId: 'throwing-getter',
		routePatterns: ['/throwing-getter/:_*'],
		get endpoint(): string {
			throw new Error("the server isn't configured");
		},
		requestTagging: 'path',
	});
	register('function', async () => new Response('ok'), 'path');
	register('returns-origin', async () => `http://${cartHost}`, 'path');
	register(
		'returns-request',
		(request) => {
			const url = new URL(request.url);
			const headers = new Headers(request.headers);
			headers.delete('cookie');
			headers.set('x-seen-upgrade', request.headers.get('upgrade') ?? 'none');
			return new Request(`http://${chatHost}/v2${url.pathname}${url.search}`, { headers });
		},
		'path',
	);
	register(
		'returns-same-path',
		(request) => new Request(new URL(new URL(request.url).pathname, `http://${cartHost}`)),
		'path',
	);
	register('invalid', 'http://bob:hunter2@bad host', 'path');
	register('function-down', () => `http://${closedHost}`, 'path');
	register(
		'throws',
		async () => {
			throw new Error('no server');
		},
		'path',
	);
	register('fetches', (request, init) => fetch(new Request(`http://${cartHost}/updates`, request), init), 'path');
	// calls fetch() itself, and goes by the signal of its request only
	register('waits', ({ signal }) => {
		const { promise, reject } = Promise.withResolvers<Response>();
		const response = new EventEmitter();
		signal.addEventListener('abort', () => (response.emit('close'), reject(signal.reason)));
		cartServer.emit('stream', response);
		return promise;
	});
	register('slow', () => new Promise((resolve) => (resolveSlow = () => resolve(`http://${cartHost}`))), 'path');

	const webFragments = getNodeMiddleware(gateway, { additionalHeaders: { 'x-additional': 'yes' } });
	const app = connect();
	app.use((request, response, next) => void webFragments(request, response, next));
	app.use((_request: http.IncomingMessage, response: http.ServerResponse) => response.end('host'));
	const server = http.createServer(app);
	const hostWss = new WebSocketServer({ noServer: true });
	server.on('upgrade', (request, socket, head) => {
		if (webFragments.upgrade(request, socket, head)) return;
		hostWss.handleUpgrade(request, socket, head, (ws) => ws.send(JSON.stringify({ name: 'host', url: request.url })));
	});
	host = await listen(server);
});

afterAll(() => {
	for (const socket of sockets) socket.destroy();
	for (const server of servers) {
		server.closeAllConnections();
		server.close();
	}
	vi.unstubAllGlobals();
});

function open(path: string, protocols: string[] = [], headers: Record<string, string> = {}) {
	const ws = new WebSocket(`ws://${host}${path}`, protocols, { headers });
	const greeting = once(ws, 'message').then(([data]) => JSON.parse(String(data)));
	greeting.catch(() => {});
	return { ws, greeting };
}

/** Opens a socket that is expected to be refused, and returns the response. */
async function openRefused(path: string, headers: Record<string, string> = {}) {
	const { ws } = open(path, [], headers);
	ws.on('error', () => {});
	const [, response] = (await once(ws, 'unexpected-response')) as [unknown, http.IncomingMessage];
	return { status: response.statusCode, headers: response.headers, body: await readBody(response) };
}

describe('WebSockets on Node.js', () => {
	it.each([
		['the path tag', '/__wf/_/request/cart/updates?a=%20b&c', 'cart', '/updates?a=%20b&c'],
		['the query tag', '/updates?a=1&__wf-fragment-id=chat', 'chat', '/updates?a=1'],
		['the path tag, for a fragment without config', '/__wf/_/request/default/updates', 'cart', '/updates'],
		["the fragment's own directory", '/__wf/cart/updates', 'cart', '/__wf/cart/updates'],
		['nothing, for the host', '/updates', 'host', '/updates'],
		// only the id in the url counts on Node.js, so that a fragment's routes can't take the host's sockets
		["nothing, on a path of a fragment's routes", '/cart/updates', 'host', '/cart/updates'],
	])('should connect a socket named by %s', async (_, path, name, url) => {
		const { ws, greeting } = open(path);
		expect(await greeting).toMatchObject({ name, url });
		ws.close();
	});

	it('should pass messages, the subprotocol and the close code through', async () => {
		const { ws, greeting } = open('/__wf/_/request/cart/updates', ['v2', 'v1']);
		await greeting;
		expect(ws.protocol).toBe('v2');
		const binary = Buffer.alloc(1 << 20, 7);
		ws.send(binary);
		const [echo, isBinary] = await once(ws, 'message');
		expect(isBinary).toBe(true);
		expect(binary.equals(echo)).toBe(true);
		ws.send('close me');
		const [last] = await once(ws, 'message');
		expect(String(last)).toHaveLength(1_000_000);
		const [code, reason] = await once(ws, 'close');
		expect([code, String(reason)]).toEqual([4001, 'bye']);
	});

	it('should send the headers of any fragment request', async () => {
		const { ws, greeting } = open('/__wf/_/request/cart/updates', [], {
			cookie: 'a=1',
			origin: 'https://shop.example',
		});
		const { headers } = await greeting;
		expect(headers).toMatchObject({
			cookie: 'a=1',
			origin: 'https://shop.example',
			'x-forwarded-host': host,
			'x-forwarded-proto': 'http',
			'x-additional': 'yes',
			'x-fragment-mode': 'embedded',
			'sec-fetch-dest': 'empty',
		});
		expect(headers.host).not.toBe(host);
		ws.close();
	});

	it.each([
		'/__wf/_/request/nope/updates',
		'/updates?__wf-fragment-id=nope',
		'/__wf/nope/updates',
		// a directory belongs to the fragment with that id, even if another fragment's routePatterns match it
		'/__wf/matched-by-cart/updates',
		// reserved, and not the directory of a fragment
		'/__wf/_/cart/updates',
	])('should answer %s with a 404', async (path) => {
		expect(await openRefused(path)).toMatchObject({ status: 404, headers: { 'x-web-fragment-id': '<none>' } });
	});

	it("should never connect to another server than the fragment's", async () => {
		const other = createFragmentServer('other');
		const otherHost = await listen(other);
		const connected = vi.fn();
		other.on('connection', connected);
		for (const path of [`/__wf/_/request/cart//${otherHost}/updates`, `//${otherHost}/updates?__wf-fragment-id=chat`]) {
			expect(await openRefused(path)).toMatchObject({ status: 404 });
		}
		expect(connected).not.toHaveBeenCalled();
	});

	it("should pass on the fragment's refusal, with a readable body", async () => {
		const refusal = await openRefused('/__wf/_/request/cart/refuse');
		expect(refusal).toMatchObject({ status: 403, body: 'denied!' });
		expect(refusal.headers).toMatchObject({ 'x-reason': 'no', 'x-web-fragment-id': 'cart' });
	});

	it.each(['Trailer: x', 'TE: trailers', 'Keep-Alive: timeout=5', 'Content-Length: 5'])(
		"should not send the fragment a header about the browser's connection: %s",
		async (header) => {
			// http.request() throws for a Trailer header, which would end the process. A raw socket can send one.
			const socket = net.connect(Number(host.split(':')[1]), '127.0.0.1');
			socket.write(
				`GET /__wf/_/request/cart/updates HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
					`Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n${header}\r\n\r\n`,
			);
			let answer = '';
			socket.on('data', (data) => (answer += data));
			// the fragment answers with the headers that it got
			await vi.waitFor(() => expect(answer).toContain('"x-fragment-mode"'));
			expect(answer).toContain('HTTP/1.1 101');
			expect(answer).not.toContain(`"${header.split(':')[0].toLowerCase()}"`);
			socket.destroy();
		},
	);

	it('should answer with a 502 when the handshake can not be sent', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const request = { url: '/__wf/_/request/cart/updates', headers: { upgrade: 'websocket', host, 'x-invalid': '\n' } };
		const socket = new net.Socket();
		const end = vi.spyOn(socket, 'end').mockReturnValue(socket);
		expect(getNodeMiddleware(gateway).upgrade(request as never, socket, Buffer.alloc(0))).toBe(true);
		expect(end.mock.calls[0][0]).toContain('HTTP/1.1 502');
		consoleError.mockRestore();
	});

	it('should answer with a 502 when the fragment is down', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/request/down/updates')).toMatchObject({ status: 502 });
		expect(consoleError).toHaveBeenCalledOnce();
		consoleError.mockRestore();
	});

	it.each(['no-endpoint', 'relative'])('should answer with a 502 when the endpoint is not a URL (%s)', async (id) => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused(`/__wf/_/request/${id}/updates`)).toMatchObject({ status: 502 });
		expect(consoleError).toHaveBeenCalledOnce();
		consoleError.mockRestore();
	});

	it('should answer with a 502 when the endpoint is a getter that throws', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/request/throwing-getter/updates')).toMatchObject({ status: 502 });
		expect(consoleError).toHaveBeenCalledOnce();
		consoleError.mockRestore();
	});

	it.each([
		['the gateway', '/__wf/unknown/updates', '404'],
		['the fragment', '/__wf/_/request/cart/refuse', '403'],
	])('should close the socket after a refusal by %s, also when the client sends more', async (_, path, status) => {
		const webFragments = getNodeMiddleware(gateway);
		const app = http.createServer();
		app.on('upgrade', (request, socket, head) => webFragments.upgrade(request, socket, head));
		const closed = new Promise<void>((resolve) =>
			app.once('connection', (socket) => socket.once('close', () => resolve())),
		);
		const port = Number((await listen(app)).split(':')[1]);
		// like a client that ignores the answer: it sends more, and doesn't close its side
		const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true });
		socket.on('error', () => {});
		let answer = '';
		socket.on('data', (data) => (answer += data));
		socket.once('end', () => setTimeout(() => socket.write('more'), 20));
		socket.write(
			`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
				`Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`,
		);
		await vi.waitFor(() => expect(answer).toContain(`HTTP/1.1 ${status}`));
		await closed;
		socket.destroy();
	});

	it('should connect to the origin that an endpoint function returns', async () => {
		const { ws, greeting } = open('/__wf/_/request/returns-origin/updates?a=1', [], { cookie: 'a=b' });
		expect(await greeting).toMatchObject({
			name: 'cart',
			url: '/updates?a=1',
			headers: { cookie: 'a=b', 'x-additional': 'yes', 'x-forwarded-host': host },
		});
		ws.close();
	});

	it('should connect to the Request that an endpoint function returns, with its own headers', async () => {
		const { ws, greeting } = open('/__wf/_/request/returns-request/updates?a=1', ['chat.v1'], { cookie: 'a=b' });
		const { name, url, headers } = await greeting;
		expect({ name, url, protocol: ws.protocol }).toEqual({ name: 'chat', url: '/v2/updates?a=1', protocol: 'chat.v1' });
		expect(headers).toMatchObject({ 'x-seen-upgrade': 'websocket', 'x-additional': 'yes' });
		expect(headers).not.toHaveProperty('cookie');
		ws.close();
	});

	it('should add the handshake headers to a Request that an endpoint function builds from scratch', async () => {
		const { ws, greeting } = open('/__wf/_/request/returns-same-path/updates', ['cart.v1'], { cookie: 'a=b' });
		const { name, headers } = await greeting;
		expect({ name, protocol: ws.protocol }).toEqual({ name: 'cart', protocol: 'cart.v1' });
		expect(headers).not.toHaveProperty('cookie');
		ws.close();
	});

	it('should name the server that an endpoint function returned when it is down', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/request/function-down/updates')).toMatchObject({ status: 502 });
		expect(consoleError.mock.calls[0][0]).toMatch(/failed to connect .* to http:\/\/127\.0\.0\.1:\d+$/);
		consoleError.mockRestore();
	});

	it("should not log the endpoint's credentials", async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/request/invalid/updates')).toMatchObject({ status: 502 });
		const logged = inspect(consoleError.mock.calls);
		expect(logged).toContain('failed to connect a WebSocket of fragment "invalid"');
		expect(logged).not.toContain('hunter2');
		consoleError.mockRestore();
	});

	it.each(['throws', 'fetches'])('should answer with a 502 when an endpoint function fails (%s)', async (id) => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused(`/__wf/_/request/${id}/updates`)).toMatchObject({ status: 502 });
		expect(consoleError).toHaveBeenCalledOnce();
		expect(consoleError.mock.calls[0][0]).toContain('has to return the origin');
		consoleError.mockRestore();
	});

	it("shouldn't connect when the browser gives up before the endpoint function returns", async () => {
		const { ws } = open('/__wf/_/request/slow/updates');
		ws.on('error', () => {});
		await vi.waitUntil(() => resolveSlow);
		const reached = vi.fn();
		cartServer.on('upgrade', reached);
		ws.terminate();
		await new Promise((resolve) => setTimeout(resolve, 50));
		resolveSlow();
		await new Promise((resolve) => setTimeout(resolve, 50));
		cartServer.off('upgrade', reached);
		expect(reached).not.toHaveBeenCalled();
	});

	it('should answer with a 501 when an endpoint function returns a Response, and explain it once', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/request/function/updates')).toMatchObject({ status: 501 });
		expect(await openRefused('/__wf/_/request/function/updates')).toMatchObject({ status: 501 });
		expect(consoleError).toHaveBeenCalledOnce();
		expect(consoleError.mock.calls[0][0]).toContain('its endpoint function returned a Response');
		consoleError.mockRestore();
	});

	it('should close the request to the fragment when the browser gives up', async () => {
		const reached = once(cartServer, 'never');
		const { ws } = open('/__wf/_/request/cart/never');
		ws.on('error', () => {});
		const [fragmentSocket] = await reached;
		ws.terminate();
		await once(fragmentSocket, 'end');
	});

	it('should keep the tag in a redirect', async () => {
		const redirect = await openRefused('/__wf/_/request/cart/redirect');
		expect(redirect).toMatchObject({ status: 302, headers: { location: '/__wf/_/request/cart/moved?a=1' } });
	});

	it('should keep the tag in a redirect to the host that a proxy forwards', async () => {
		const redirect = await openRefused('/__wf/_/request/cart/redirect-public', {
			'x-forwarded-host': 'public.example',
		});
		expect(redirect.headers.location).toBe('https://public.example/__wf/_/request/cart/moved');
	});

	it('should leave other protocols to the app', () => {
		const webFragments = getNodeMiddleware(gateway);
		const request = { url: '/__wf/_/request/cart/updates', headers: { upgrade: 'h2c', host } };
		expect(webFragments.upgrade(request as http.IncomingMessage, new net.Socket(), Buffer.alloc(0))).toBe(false);
	});
});

const environments = {
	node: (url: string, init?: RequestInit) => fetch(new URL(url, `http://${host}`), { redirect: 'manual', ...init }),
	web: (url: string, init?: RequestInit) =>
		getWebMiddleware(gateway)(new Request(new URL(url, 'http://shop.example'), init), async () => new Response('host')),
};

describe.each(Object.entries(environments))('tagged HTTP requests (%s)', (_, request) => {
	// Node.js's fetch() sends its own Sec-Fetch-Mode, but no Sec-Fetch-Dest, like a page that isn't a secure context
	const data = { headers: { 'sec-fetch-dest': 'empty' } };

	it.each([
		['/__wf/_/request/cart/events?a=1', data, 'cart', '/events?a=1'],
		['/events?a=1&__wf-fragment-id=chat', data, 'chat', '/events?a=1'],
		['/__wf/_/request/cart/events', {}, 'cart', '/events'],
	])('should send %s to the fragment', async (url, init, name, expectedUrl) => {
		const response = await request(url, init);
		expect(await response.json()).toMatchObject({ name, url: expectedUrl });
		expect(response.headers.get('x-web-fragment-id')).toBe(name);
	});

	it('should pass on the body of a beacon', async () => {
		const response = await request('/__wf/_/request/cart/log', { method: 'POST', body: 'left the page', ...data });
		expect(await response.json()).toMatchObject({ name: 'cart', url: '/log', body: 'left the page' });
	});

	it.each(['document', 'iframe', 'script'])("shouldn't serve a tagged url as a %s", async (dest) => {
		const headers = { 'sec-fetch-dest': dest };
		const response = await request('/__wf/_/request/cart/page', { headers });
		expect(response.status).toBe(404);
		// a tag in the query means nothing there
		expect(await (await request('/other?__wf-fragment-id=chat', { headers })).text()).toBe('host');
	});

	it.each(['/__wf/_/request/nope/events', '/events?__wf-fragment-id=nope', '/__wf/_/other/cart/events'])(
		'should answer %s with a 404',
		async (url) => {
			const response = await request(url, data);
			expect(response.status).toBe(404);
			expect(response.headers.get('x-web-fragment-id')).toBe('<none>');
		},
	);

	it('should keep the tag in redirects on the same origin', async () => {
		const location = async (url: string) => (await request(url, data)).headers.get('location');
		expect(await location('/__wf/_/request/cart/redirect')).toBe('/__wf/_/request/cart/moved?a=1');
		expect(await location('/redirect?__wf-fragment-id=chat')).toBe('/moved?a=1&__wf-fragment-id=chat');
		expect(await location('/__wf/_/request/cart/redirect-away')).toBe('https://other.example/moved');
	});

	it('should keep the tag in redirects to the host that a proxy forwards', async () => {
		const location = async (url: string, forwardedHost?: string) => {
			const headers = { ...data.headers, ...(forwardedHost && { 'x-forwarded-host': forwardedHost }) };
			return (await request(url, { headers })).headers.get('location');
		};
		const path = '/__wf/_/request/cart/redirect-public';
		const tagged = 'https://public.example/__wf/_/request/cart/moved?a=1';
		expect(await location(path, 'public.example')).toBe(tagged);
		// each proxy can add its own host, the browser's one is the first
		expect(await location(path, 'public.example, proxy.internal')).toBe(tagged);
		expect(await location('/redirect-public?__wf-fragment-id=chat', 'public.example')).toBe(
			'https://public.example/moved?a=1&__wf-fragment-id=chat',
		);
		expect(await location(path, 'proxy.internal')).toBe('https://public.example/moved?a=1');
		expect(await location(path)).toBe('https://public.example/moved?a=1');
	});

	it("shouldn't serve a tagged url as a page to a browser that doesn't send Sec-Fetch-Dest", async () => {
		// what browsers send for a page or a frame that isn't a secure context
		const headers = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
		expect((await request('/__wf/_/request/cart/page', { headers })).status).toBe(404);
		expect(await (await request('/other?__wf-fragment-id=chat', { headers })).text()).toBe('host');
		// an EventSource request and a beacon
		for (const accept of ['text/event-stream', '*/*']) {
			expect((await request('/__wf/_/request/cart/events', { headers: { accept } })).status).toBe(200);
		}
	});

	it("should never send a request to another server than the fragment's", async () => {
		expect((await request('/__wf/_/request/cart//evil.example/events', data)).status).toBe(404);
	});

	it('should tell the browser the requestTagging config, but not one that the fragment sends', async () => {
		const softNavigation = (fragmentId: string) =>
			request('/page', {
				headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded', 'x-web-fragment-id': fragmentId },
			});
		expect((await softNavigation('cart')).headers.get('x-web-fragment-request-tagging')).toBe('path');
		expect((await softNavigation('chat')).headers.get('x-web-fragment-request-tagging')).toBe('query');
		expect((await softNavigation('default')).headers.get('x-web-fragment-request-tagging')).toBe('path');
	});
});

describe('tagged HTTP requests (client disconnect)', () => {
	it.each([
		'cart/stream',
		'cart/stream?started',
		'returns-origin/stream',
		'returns-origin/stream?started',
		'waits/stream',
	])('should tell the fragment when the client leaves (%s)', async (path) => {
		const reached = once(cartServer, 'stream');
		const request = http.get(`http://${host}/__wf/_/request/${path}`, { agent: false });
		request.on('error', () => {});
		const [fragmentResponse] = (await reached) as [http.ServerResponse];
		const closed = vi.fn();
		fragmentResponse.on('close', closed);
		// on Node.js, a Request made from another one follows its signal only until one in between is collected
		await collectGarbage();
		request.destroy();
		await vi.waitFor(() => expect(closed).toHaveBeenCalled(), { timeout: 2000 });
	});
});

describe('tagged HTTP requests (service worker)', () => {
	beforeAll(() => {
		// pretend that globalThis is the global of a Service Worker, as in gateway.spec.ts
		const define = (name: string, value: unknown) =>
			Object.defineProperty(globalThis, name, { configurable: true, value });
		define(
			'ServiceWorkerGlobalScope',
			class {
				static [Symbol.hasInstance](instance: unknown) {
					return instance === globalThis;
				}
			},
		);
		define('location', { origin: 'http://shop.example' });
		define('registration', {});
	});
	afterAll(() => {
		for (const name of ['ServiceWorkerGlobalScope', 'location', 'registration'])
			Reflect.deleteProperty(globalThis, name);
	});

	/** The browser adds the Sec-Fetch-Dest header only after the Service Worker, which sees the destination instead. */
	const request = (url: string, destination: string) => {
		const request = new Request(new URL(url, 'http://shop.example'));
		Object.defineProperty(request, 'destination', { value: destination });
		return getWebMiddleware(gateway)(request, async () => new Response('host'));
	};

	it('should send EventSource requests and beacons to the fragment', async () => {
		expect(await (await request('/__wf/_/request/cart/events', '')).json()).toMatchObject({
			name: 'cart',
			url: '/events',
		});
	});

	it("should show the fragment's error when its endpoint is not a URL", async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const request = new Request('http://shop.example/relative/page');
		Object.defineProperty(request, 'destination', { value: 'document' });
		const shell = new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } });
		const html = await (await getWebMiddleware(gateway)(request, async () => shell)).text();
		expect(html).toContain('fragment-id="relative"');
		expect(html).not.toContain('direct-endpoint');
		consoleError.mockRestore();
	});

	it.each([
		['cart', 'http:'],
		['returns-origin', 'http:'],
		['returns-same-path', 'http:'],
		['returns-request', undefined], // with another path
		['function', undefined],
	])("should tell the browser the fragment's server if it's known (%s)", async (id, protocol) => {
		const headers = { 'x-fragment-mode': 'embedded', 'x-web-fragment-id': id };
		const softNavigation = new Request(`http://shop.example/${id}/page`, { headers });
		Object.defineProperty(softNavigation, 'destination', { value: '' });
		const response = await getWebMiddleware(gateway)(softNavigation, async () => new Response('host'));
		const directEndpoint = response.headers.get('x-web-fragment-direct-endpoint');

		const navigation = new Request(`http://shop.example/${id}/page`);
		Object.defineProperty(navigation, 'destination', { value: 'document' });
		const shell = new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } });
		const html = await (await getWebMiddleware(gateway)(navigation, async () => shell)).text();
		expect(html).toContain(`fragment-id="${id}"`);
		if (protocol) {
			expect(new URL(directEndpoint!).origin).toBe(directEndpoint);
			expect(html).toContain(` direct-endpoint="${directEndpoint}"`);
		} else {
			expect(directEndpoint).toBeNull();
			expect(html).not.toContain('direct-endpoint');
		}
	});

	it.each(['document', 'iframe', 'frame', 'script', 'embed', 'object'])(
		"shouldn't serve a tagged url as a %s",
		async (destination) => {
			expect((await request('/__wf/_/request/cart/page', destination)).status).toBe(404);
			expect(await (await request('/other?__wf-fragment-id=chat', destination)).text()).toBe('host');
		},
	);
});

describe('requestTagging config', () => {
	it('should be passed to a pierced fragment', async () => {
		const response = await getWebMiddleware(gateway)(
			new Request('http://shop.example/page', { headers: { 'sec-fetch-dest': 'document' } }),
			async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
		);
		expect(await response.text()).toContain('fragment-id="cart" request-tagging="path"');
	});

	it.each(['header', false, null])('should reject %j', (requestTagging) => {
		expect(() =>
			new FragmentGateway().registerFragment({
				fragmentId: 'cart',
				endpoint: 'http://cart.example',
				routePatterns: [],
				requestTagging: requestTagging as 'path',
			}),
		).toThrow(`must be 'path' or 'query', but is ${JSON.stringify(requestTagging)}`);
	});
});
