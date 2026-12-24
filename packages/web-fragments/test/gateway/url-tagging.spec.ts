import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import connect from 'connect';
import { WebSocket, WebSocketServer } from 'ws';
import { FragmentGateway } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

/** Runs a real gateway in front of two real fragment servers. All of them, and the host, have a WebSocket at /updates. */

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
	const server = http.createServer(async (request, response) => {
		if (request.url === '/redirect') return response.writeHead(302, { location: '/moved?a=1' }).end();
		if (request.url === '/redirect-away')
			return response.writeHead(302, { location: 'https://other.example/moved' }).end();
		if (request.url === '/page')
			return response.setHeader('content-type', 'text/html').end(`<html><body>${name}</body></html>`);
		json(response, { name, url: request.url, headers: request.headers, body: await readBody(request) });
	});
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
			case '/never':
				server.emit('never', socket);
				return;
		}
		wss.handleUpgrade(request, socket, head, (ws) => {
			ws.send(JSON.stringify({ name, url: request.url, headers: request.headers }));
			ws.on('message', (data, isBinary) => {
				if (data.toString() === 'close me') {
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
	const register = (fragmentId: string, endpoint: string | typeof fetch, urlTagging?: 'path' | 'query') =>
		gateway.registerFragment({
			fragmentId,
			endpoint,
			urlTagging,
			routePatterns: [`/${fragmentId}/:_*`, `/__wf/matched-by-${fragmentId}/:_*`, '/page'],
		});
	register('cart', `http://${cartHost}`, 'path');
	register('chat', `http://${chatHost}`, 'query');
	register('untagged', `http://${cartHost}`);
	register('down', `http://${closedHost}`, 'path');
	register('function', async () => new Response('ok'), 'path');

	const webFragments = getNodeMiddleware(gateway, { additionalHeaders: { 'x-additional': 'yes' } });
	const app = connect();
	app.use(webFragments);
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
async function openRefused(path: string) {
	const { ws } = open(path);
	ws.on('error', () => {});
	const [, response] = (await once(ws, 'unexpected-response')) as [unknown, http.IncomingMessage];
	return { status: response.statusCode, headers: response.headers, body: await readBody(response) };
}

describe('WebSockets on Node.js', () => {
	it.each([
		['the path tag', '/__wf/_/ws/cart/updates?a=%20b&c', 'cart', '/updates?a=%20b&c'],
		['the query tag', '/updates?a=1&__wf-fragment-id=chat', 'chat', '/updates?a=1'],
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
		const { ws, greeting } = open('/__wf/_/ws/cart/updates', ['v2', 'v1']);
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
		const { ws, greeting } = open('/__wf/_/ws/cart/updates', [], { cookie: 'a=1', origin: 'https://shop.example' });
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
		'/__wf/_/ws/nope/updates',
		'/updates?__wf-fragment-id=nope',
		'/__wf/nope/updates',
		// a directory belongs to the fragment with that id, even if another fragment's routePatterns match it
		'/__wf/matched-by-cart/updates',
		// fragments that didn't turn on urlTagging aren't reachable on every path
		'/__wf/_/ws/untagged/updates',
		'/updates?__wf-fragment-id=untagged',
		'/__wf/_/http/cart/updates',
	])('should answer %s with a 404', async (path) => {
		expect(await openRefused(path)).toMatchObject({ status: 404, headers: { 'x-web-fragment-id': '<none>' } });
	});

	it("should never connect to another server than the fragment's", async () => {
		const other = createFragmentServer('other');
		const otherHost = await listen(other);
		const connected = vi.fn();
		other.on('connection', connected);
		for (const path of [`/__wf/_/ws/cart//${otherHost}/updates`, `//${otherHost}/updates?__wf-fragment-id=chat`]) {
			expect(await openRefused(path)).toMatchObject({ status: 404 });
		}
		expect(connected).not.toHaveBeenCalled();
	});

	it("should pass on the fragment's refusal, with a readable body", async () => {
		const refusal = await openRefused('/__wf/_/ws/cart/refuse');
		expect(refusal).toMatchObject({ status: 403, body: 'denied!' });
		expect(refusal.headers).toMatchObject({ 'x-reason': 'no', 'x-web-fragment-id': 'cart' });
	});

	it.each(['Trailer: x', 'TE: trailers', 'Keep-Alive: timeout=5', 'Content-Length: 5'])(
		"should not send the fragment a header about the browser's connection: %s",
		async (header) => {
			// http.request() throws for a Trailer header, which would end the process. A raw socket can send one.
			const socket = net.connect(Number(host.split(':')[1]), '127.0.0.1');
			socket.write(
				`GET /__wf/_/ws/cart/updates HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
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
		const request = { url: '/__wf/_/ws/cart/updates', headers: { upgrade: 'websocket', host, 'x-invalid': '\n' } };
		const socket = new net.Socket();
		const end = vi.spyOn(socket, 'end').mockReturnValue(socket);
		expect(getNodeMiddleware(gateway).upgrade(request as never, socket, Buffer.alloc(0))).toBe(true);
		expect(end.mock.calls[0][0]).toContain('HTTP/1.1 502');
		consoleError.mockRestore();
	});

	it('should answer with a 502 when the fragment is down', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/ws/down/updates')).toMatchObject({ status: 502 });
		expect(consoleError).toHaveBeenCalledOnce();
		consoleError.mockRestore();
	});

	it('should answer with a 501 for an endpoint function, and explain it once', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await openRefused('/__wf/_/ws/function/updates')).toMatchObject({ status: 501 });
		expect(await openRefused('/__wf/_/ws/function/updates')).toMatchObject({ status: 501 });
		expect(consoleError).toHaveBeenCalledOnce();
		expect(consoleError.mock.calls[0][0]).toContain('its endpoint is a function');
		consoleError.mockRestore();
	});

	it('should close the request to the fragment when the browser gives up', async () => {
		const reached = once(cartServer, 'never');
		const { ws } = open('/__wf/_/ws/cart/never');
		ws.on('error', () => {});
		const [fragmentSocket] = await reached;
		ws.terminate();
		await once(fragmentSocket, 'end');
	});

	it('should keep the tag in a redirect', async () => {
		const redirect = await openRefused('/__wf/_/ws/cart/redirect');
		expect(redirect).toMatchObject({ status: 302, headers: { location: '/__wf/_/ws/cart/moved?a=1' } });
	});

	it('should leave other protocols to the app', () => {
		const webFragments = getNodeMiddleware(gateway);
		const request = { url: '/__wf/_/ws/cart/updates', headers: { upgrade: 'h2c', host } };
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
		['/__wf/_/http/cart/events?a=1', data, 'cart', '/events?a=1'],
		['/events?a=1&__wf-fragment-id=chat', data, 'chat', '/events?a=1'],
		['/__wf/_/http/cart/events', {}, 'cart', '/events'],
	])('should send %s to the fragment', async (url, init, name, expectedUrl) => {
		const response = await request(url, init);
		expect(await response.json()).toMatchObject({ name, url: expectedUrl });
		expect(response.headers.get('x-web-fragment-id')).toBe(name);
	});

	it('should pass on the body of a beacon', async () => {
		const response = await request('/__wf/_/http/cart/log', { method: 'POST', body: 'left the page', ...data });
		expect(await response.json()).toMatchObject({ name: 'cart', url: '/log', body: 'left the page' });
	});

	it.each(['document', 'iframe', 'script'])("shouldn't serve a tagged url as a %s", async (dest) => {
		const headers = { 'sec-fetch-dest': dest };
		const response = await request('/__wf/_/http/cart/page', { headers });
		expect(response.status).toBe(404);
		// a tag in the query means nothing there
		expect(await (await request('/other?__wf-fragment-id=chat', { headers })).text()).toBe('host');
	});

	it.each(['/__wf/_/http/nope/events', '/events?__wf-fragment-id=nope', '/__wf/_/http/untagged/events'])(
		'should answer %s with a 404',
		async (url) => {
			const response = await request(url, data);
			expect(response.status).toBe(404);
			expect(response.headers.get('x-web-fragment-id')).toBe('<none>');
		},
	);

	it('should keep the tag in redirects on the same origin', async () => {
		const location = async (url: string) => (await request(url, data)).headers.get('location');
		expect(await location('/__wf/_/http/cart/redirect')).toBe('/__wf/_/http/cart/moved?a=1');
		expect(await location('/redirect?__wf-fragment-id=chat')).toBe('/moved?a=1&__wf-fragment-id=chat');
		expect(await location('/__wf/_/http/cart/redirect-away')).toBe('https://other.example/moved');
	});

	it("should never send a request to another server than the fragment's", async () => {
		expect((await request('/__wf/_/http/cart//evil.example/events', data)).status).toBe(404);
	});

	it('should tell the browser the urlTagging config, but not one that the fragment sends', async () => {
		const softNavigation = (fragmentId: string) =>
			request('/page', {
				headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded', 'x-web-fragment-id': fragmentId },
			});
		expect((await softNavigation('cart')).headers.get('x-web-fragment-url-tagging')).toBe('path');
		expect((await softNavigation('chat')).headers.get('x-web-fragment-url-tagging')).toBe('query');
		expect((await softNavigation('untagged')).headers.has('x-web-fragment-url-tagging')).toBe(false);
	});
});

describe('urlTagging config', () => {
	it('should be passed to a pierced fragment', async () => {
		const response = await getWebMiddleware(gateway)(
			new Request('http://shop.example/page', { headers: { 'sec-fetch-dest': 'document' } }),
			async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
		);
		expect(await response.text()).toContain('fragment-id="cart" url-tagging="path"');
	});

	it('should reject other values', () => {
		expect(() =>
			new FragmentGateway().registerFragment({
				fragmentId: 'cart',
				endpoint: 'http://cart.example',
				routePatterns: [],
				urlTagging: 'header' as 'path',
			}),
		).toThrow(`must be 'path' or 'query', but is "header"`);
	});
});
