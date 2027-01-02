import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import connect from 'connect';
import { FragmentGateway } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

/** Everything under /__wf/<fragmentId>/ goes to the fragment with that id. */

const gateway = new FragmentGateway();
const answer = (name: string) => (request: Request) => {
	const { pathname, search } = new URL(request.url);
	if (pathname.endsWith('/login')) return Response.redirect('https://login.example.com/', 302);
	return Response.json({ name, url: pathname + search, method: request.method });
};
const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
gateway.registerFragment({
	fragmentId: 'com.example.shop',
	// neither pattern takes requests from another fragment's directory
	routePatterns: ['/:_*', '/__wf/com.example.cart/:_*'],
	endpoint: answer('shop'),
});
gateway.registerFragment({ fragmentId: 'com.example.cart', endpoint: answer('cart') });
const warnings = consoleWarn.mock.calls.flat().join('\n');
consoleWarn.mockRestore();

let server: http.Server;
beforeAll(async () => {
	fetchMock.disableMocks();
	const app = connect();
	const webFragments = getNodeMiddleware(gateway);
	app.use((request, response, next) => void webFragments(request, response, next));
	app.use((_request, response) => response.end('host'));
	server = http.createServer(app).listen(0, '127.0.0.1');
	await once(server, 'listening');
});
afterAll(() => {
	server.close();
	fetchMock.enableMocks();
});

const environments = {
	node: (url: string, init?: RequestInit) =>
		fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url}`, init),
	web: (url: string, init?: RequestInit) =>
		getWebMiddleware(gateway)(new Request(new URL(url, 'http://shop.example'), init), async () => new Response('host')),
};

describe.each(Object.entries(environments))("a fragment's directory (%s)", (_, request) => {
	it.each([
		['fetch() and XHR', { 'sec-fetch-dest': 'empty' }],
		['scripts', { 'sec-fetch-dest': 'script' }],
		['requests that do not say what they are', undefined],
		['EventSource requests', { accept: 'text/event-stream', 'sec-fetch-dest': 'empty' }],
		['requests that name another fragment', { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'com.example.shop' }],
	])('should send %s to the fragment with that id', async (_, headers) => {
		const response = await request('/__wf/com.example.cart/api/items?page=2', { headers });
		expect(await response.json()).toEqual({
			name: 'cart',
			url: '/__wf/com.example.cart/api/items?page=2',
			method: 'GET',
		});
		expect(response.headers.get('x-web-fragment-id')).toBe('com.example.cart');
	});

	it('should send a POST and an encoded id to the fragment', async () => {
		const response = await request('/__wf/%63om.example.cart/api/items', { method: 'POST', body: 'item' });
		expect(await response.json()).toMatchObject({ name: 'cart', method: 'POST' });
	});

	it('should reserve nothing inside the directory, and pass the path on unchanged', async () => {
		const response = await request('/__wf/com.example.cart/_/request/x/?a=%2F');
		expect(await response.json()).toMatchObject({ name: 'cart', url: '/__wf/com.example.cart/_/request/x/?a=%2F' });
	});

	it("should answer reframed's iframe request with the stub", async () => {
		const response = await request('/__wf/com.example.cart/?__wf=reframed', {
			headers: { 'sec-fetch-dest': 'iframe' },
		});
		expect(await response.text()).toContain('<title>Web Fragments: reframed</title>');
	});

	it('should send a page or file that is opened by itself to the fragment, without the app shell', async () => {
		const response = await request('/__wf/com.example.cart/invoice.json', {
			method: 'POST',
			body: 'item',
			headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
		});
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(response.headers.get('x-web-fragment-id')).toBe('com.example.cart');
		// a soft navigation to the same url gets rewritten html
		expect(response.headers.get('vary')).toContain('sec-fetch-dest');
		expect(await response.json()).toEqual({
			name: 'cart',
			url: '/__wf/com.example.cart/invoice.json',
			method: 'POST',
		});
	});

	it('should pass on a redirect of a page that is opened by itself', async () => {
		const response = await request('/__wf/com.example.cart/login', {
			headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
			redirect: 'manual',
		});
		expect(response.status).toBe(302);
		expect(response.headers.get('location')).toBe('https://login.example.com/');
	});

	it.each(['script', 'empty', 'document', 'iframe'])(
		'should answer a %s of an unknown fragment with a 404',
		async (dest) => {
			const response = await request('/__wf/com.example.nope/app.js', { headers: { 'sec-fetch-dest': dest } });
			expect(response.status).toBe(404);
			expect(await response.text()).toBe('No fragment is registered with the id "com.example.nope"');
			expect(response.headers.get('content-type')).toBe('text/plain;charset=UTF-8');
			expect(response.headers.get('x-web-fragment-id')).toBe('<none>');
		},
	);

	it.each([
		'/__wf/COM.example.cart/app.js',
		'/__wf/%zz/app.js',
		'/__wf//app.js',
		'/__wf/_/app.js',
		'/__wf/_/request/com.example.cart/x',
	])('should answer %s with a 404', async (url) => expect((await request(url)).status).toBe(404));

	it('should still match files directly in /__wf/ by the route patterns', async () => {
		expect(await (await request('/__wf/client-1234.js')).json()).toMatchObject({ name: 'shop' });
	});
});

describe('route patterns in a directory', () => {
	it('should warn about a pattern for the directory of another id', () => {
		expect(warnings).toContain(
			'the route pattern "/__wf/com.example.cart/:_*" of fragment "com.example.shop" has no effect',
		);
		expect(warnings).toContain("use the directory's name as the `fragmentId`");
		expect(warnings).toContain('This will be an error in 1.0.');
	});

	it('should throw for such a pattern in routes, which is new API', () => {
		expect(() =>
			new FragmentGateway().registerFragment({
				fragmentId: 'com.example.shop',
				routes: { assets: ['/__wf/com.example.cart/:_*'] },
				endpoint: 'https://shop.example.com',
			}),
		).toThrow(
			'the route pattern "/__wf/com.example.cart/:_*" in `routes` of fragment "com.example.shop" has no effect',
		);
	});

	it("should not warn about a fragment's own directory", () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		new FragmentGateway().registerFragment({
			fragmentId: 'com.example.cart',
			routes: { navigations: ['/cart/:_*'], assets: ['/__wf/com.example.cart/:_*'] },
			endpoint: 'https://cart.example.com',
		});
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});
});

/** Registers a fragment in a new gateway, and returns the warnings. */
function register(fragmentId: string, navigations: string[] = []): string {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	try {
		new FragmentGateway().registerFragment({
			fragmentId,
			routes: { navigations },
			endpoint: 'https://cart.example.com',
		});
		return warn.mock.calls.flat().join('\n');
	} finally {
		warn.mockRestore();
	}
}

describe('two fragments with the same id', () => {
	it('should ignore the second one, and warn', async () => {
		const gateway = new FragmentGateway();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const register = (name: string) =>
			gateway.registerFragment({
				fragmentId: 'com.example.cart',
				routes: { navigations: [`/${name}`] },
				endpoint: answer(name),
			});
		register('first');
		expect(warn).not.toHaveBeenCalled();
		register('second');
		const messages = warn.mock.calls.flat();
		warn.mockRestore();

		expect(messages).toEqual([
			'\x1b[33m Web Fragments gateway warning: a fragment with the id "com.example.cart" is already registered, so this' +
				' registration is ignored. Give each fragment an id of its own. This will be an error in 1.0. \x1b[0m',
		]);
		const middleware = getWebMiddleware(gateway);
		const request = new Request('http://shop.example/__wf/com.example.cart/app.js');
		expect(await (await middleware(request, async () => new Response('host'))).json()).toMatchObject({ name: 'first' });
		expect(gateway.matchRequestToFragment('/second')).toBeNull();
	});
});

describe('reserved urls', () => {
	it.each(['/__wf/client.js', '/__wf/:_*', '/__wf/_/request/:_*'])(
		'should throw for the route pattern %s in routes',
		(pattern) => {
			expect(() => register('com.example.cart', [pattern])).toThrow(
				`the route pattern "${pattern}" in \`routes\` of fragment "com.example.cart" is for urls that are reserved for Web Fragments`,
			);
		},
	);

	it.each(['/__wf/client.js', '/__wf/_/request/:_*'])(
		'should warn about the route pattern %s in the deprecated routePatterns',
		(pattern) => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			new FragmentGateway().registerFragment({
				fragmentId: 'com.example.cart',
				routePatterns: [pattern],
				endpoint: 'https://cart.example.com',
			});
			expect(warn.mock.calls.flat().join('\n')).toContain(
				`the route pattern "${pattern}" of fragment "com.example.cart" is for urls that are reserved for Web Fragments`,
			);
			expect(warn.mock.calls.flat().join('\n')).toContain('This will be an error in 1.0.');
			warn.mockRestore();
		},
	);

	it.each(['/__wf', '/:_*', '/__wfx/:_*'])('should not warn about the route pattern %s', (pattern) => {
		expect(register('com.example.cart', [pattern])).toBe('');
	});
});

describe('the syntax of a fragment id', () => {
	const label = 'a'.repeat(63);
	const longestId = [label, label, label, 'a'.repeat(61)].join('.');

	it.each([
		'com.example.cart',
		'com.example.payment-form',
		'com.3m.cart',
		'3com.example.cart',
		'test.cart',
		`test.${label}`,
		longestId,
	])('should accept "%s"', (id) => expect(register(id)).toBe(''));

	it.each(['cart', 'a', '2fa', 'payment-form', label])('should warn that "%s" has no domain', (id) =>
		expect(register(id)).toBe(
			`\x1b[33m Web Fragments gateway warning: the fragment id "${id}" needs a domain, such as "com.example.${id}".` +
				' This will be an error in 1.0. See https://web-fragments.dev/documentation/naming-fragments \x1b[0m',
		),
	);

	it('should log one warning for an id that is not valid and has no domain', () => {
		const message = register('shoppingCart');
		expect(message).toContain('the fragment id "shoppingCart" is not valid');
		expect(message).not.toContain('needs a domain');
	});

	it.each([
		'shoppingCart',
		'Cart',
		'cart-',
		'com..cart',
		'com.-cart',
		'cart.',
		'my_cart',
		'my cart',
		`${label}a`,
		`${longestId}a`,
	])('should warn about "%s"', (id) =>
		expect(register(id)).toMatch(/the fragment id ".+" is not valid.* This will be an error in 1\.0/),
	);

	it.each(['', '_', '_cart', '-cart', '.cart', '/cart', '~cart'])('should throw an error for "%s"', (id) => {
		expect(() => register(id)).toThrow('must start with a letter or digit');
	});
});
