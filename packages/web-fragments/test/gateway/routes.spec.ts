import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import connect from 'connect';
import { FragmentGateway } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

/**
 * Routing by the type of request, with `routes`: see specs/request-routing.md.
 *
 * Two sibling fragments and the app shell all use `/api/items`, as they would on their own servers.
 */

const answer = (name: string) => (request: Request) => {
	const { pathname, search } = new URL(request.url);
	return new Response(`<p>${name} ${pathname}${search}</p>`, { headers: { 'content-type': 'text/html' } });
};

const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'test.shop',
	endpoint: answer('shop'),
	routes: { navigations: ['/shop/:_*'], assets: ['/shop-assets/:_*'] },
});
gateway.registerFragment({ fragmentId: 'test.cart', endpoint: answer('cart') });
gateway.registerFragment({
	fragmentId: 'test.legacy',
	endpoint: answer('legacy'),
	routePatterns: ['/legacy/:_*'],
});
const warnings = consoleWarn.mock.calls.flat().join('\n');
consoleWarn.mockRestore();

const appShell =
	'<!doctype html><html><head></head><body><web-fragment fragment-id="test.shop"></web-fragment></body></html>';

let server: http.Server;
beforeAll(async () => {
	fetchMock.disableMocks();
	const app = connect();
	const webFragments = getNodeMiddleware(gateway);
	app.use((request, response, next) => void webFragments(request, response, next));
	app.use((request, response) => {
		if (request.headers['sec-fetch-dest'] === 'document' || request.headers.accept?.includes('text/html')) {
			response.setHeader('content-type', 'text/html');
			return response.end(appShell);
		}
		if (request.url === '/own-vary') return response.writeHead(200, { Vary: 'Accept' }).end('host');
		response.end('host');
	});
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
		getWebMiddleware(gateway)(new Request(new URL(url, 'http://shop.example'), init), async (request) => {
			const html =
				request?.headers.get('sec-fetch-dest') === 'document' || request?.headers.get('accept')?.includes('text/html');
			if (html) return new Response(appShell, { headers: { 'content-type': 'text/html' } });
			return new URL(request?.url ?? url, 'http://shop.example').pathname === '/own-vary'
				? new Response('host', { headers: { vary: 'Accept' } })
				: new Response('host');
		}),
};

const tagged = (fragmentId: string) => ({ 'sec-fetch-dest': 'empty', 'x-web-fragment-id': fragmentId });

describe.each(Object.entries(environments))('routes (%s)', (_, request) => {
	// routing warnings are tested below, with a gateway of their own
	beforeAll(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
	afterAll(() => vi.restoreAllMocks());

	describe("a fragment's fetch() and XHR calls", () => {
		it.each([
			['test.shop', 'shop'],
			['test.cart', 'cart'],
		])('should send the calls of %s to it, whatever their path', async (fragmentId, name) => {
			const response = await request('/api/items?page=2', { headers: tagged(fragmentId) });
			expect(await response.text()).toBe(`<p>${name} /api/items?page=2</p>`);
			expect(response.headers.get('x-web-fragment-id')).toBe(fragmentId);
			// one url has a different answer for each fragment, so caches have to key on the header
			expect(response.headers.get('vary')).toContain('x-web-fragment-id');
		});

		it('should send a call to a page url of another fragment to the fragment that made it', async () => {
			const response = await request('/shop/item', { headers: tagged('test.cart') });
			expect(await response.text()).toBe('<p>cart /shop/item</p>');
		});

		it('should send a call with any method to the fragment that made it', async () => {
			const response = await request('/api/items', {
				method: 'POST',
				body: 'item',
				headers: tagged('test.cart'),
			});
			expect(await response.text()).toBe('<p>cart /api/items</p>');
		});

		it("should send a call to another fragment's directory to that fragment", async () => {
			const response = await request('/__wf/test.shop/api/items', { headers: tagged('test.cart') });
			expect(await response.text()).toBe('<p>shop /__wf/test.shop/api/items</p>');
		});
	});

	describe('calls that are not tagged with the id of a fragment that uses routes', () => {
		it('should send an untagged call to the app shell', async () => {
			const response = await request('/api/items', { headers: { 'sec-fetch-dest': 'empty' } });
			expect(await response.text()).toBe('host');
			// a fragment's call to the same url, and a page load of it, can get another answer, so a cache must keep them apart
			expect(response.headers.get('vary')?.replaceAll(' ', '')).toBe('sec-fetch-dest,x-web-fragment-id');
		});

		it("should add Sec-Fetch-Dest and X-Web-Fragment-Id to the app shell's own Vary", async () => {
			const response = await request('/own-vary', { headers: { 'sec-fetch-dest': 'empty' } });
			expect(response.headers.get('vary')?.toLowerCase().replaceAll(' ', '')).toBe(
				'accept,sec-fetch-dest,x-web-fragment-id',
			);
		});

		it("should not add Vary to the app shell's files", async () => {
			const response = await request('/app.js', { headers: { 'sec-fetch-dest': 'script' } });
			expect(response.headers.get('vary')).toBeNull();
		});

		it('should match an untagged call with the assets patterns, like a Web Worker fetching a file', async () => {
			const response = await request('/shop-assets/data.json', { headers: { 'sec-fetch-dest': 'empty' } });
			expect(await response.text()).toBe('<p>shop /shop-assets/data.json</p>');
		});

		it('should not match an untagged call with the navigations patterns', async () => {
			const response = await request('/shop/item.data', { headers: { 'sec-fetch-dest': 'empty' } });
			expect(await response.text()).toBe('host');
		});

		it('should match a call with an unknown id by its path, as for a second <web-fragment> of a fragment', async () => {
			const response = await request('/shop-assets/data.json', { headers: tagged('test.shop-copy') });
			expect(await response.text()).toBe('<p>shop /shop-assets/data.json</p>');
			const other = await request('/api/items', { headers: tagged('test.shop-copy') });
			expect(await other.text()).toBe('host');
		});

		it('should route the calls of a fragment with routePatterns by their path, as before', async () => {
			const own = await request('/legacy/api', { headers: tagged('test.legacy') });
			expect(await own.text()).toBe('<p>legacy /legacy/api</p>');
			const toHost = await request('/api/items', { headers: tagged('test.legacy') });
			expect(await toHost.text()).toBe('host');
		});
	});

	describe('assets', () => {
		it('should send a file that matches the assets patterns to the fragment, whoever requests it', async () => {
			const response = await request('/shop-assets/app.js', { headers: { 'sec-fetch-dest': 'script' } });
			expect(await response.text()).toBe('<p>shop /shop-assets/app.js</p>');
		});

		it('should not match a file with the navigations patterns', async () => {
			const response = await request('/shop/app.js', { headers: { 'sec-fetch-dest': 'script' } });
			expect(await response.text()).toBe('host');
		});
	});

	describe('navigations', () => {
		it('should pierce the fragment into a page that matches the navigations patterns', async () => {
			const response = await request('/shop/item', { headers: { 'sec-fetch-dest': 'document' } });
			expect(response.headers.get('x-web-fragment-id')).toBe('test.shop');
			expect(await response.text()).toContain('<p>shop /shop/item</p>');
		});

		it("should serve the fragment's html for a soft navigation", async () => {
			const response = await request('/shop/item', {
				headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded', 'x-web-fragment-id': 'test.shop' },
			});
			expect(await response.text()).toContain('<p>shop /shop/item</p>');
		});

		it("should answer the reframed iframe's request with the stub", async () => {
			const response = await request('/shop/item?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } });
			expect(await response.text()).toContain('<title>Web Fragments: reframed</title>');
		});

		it('should not pierce a page that only matches the assets patterns', async () => {
			const response = await request('/shop-assets/page', { headers: { 'sec-fetch-dest': 'document' } });
			expect(response.headers.get('x-web-fragment-id')).toBe('<app-shell>');
		});
	});
	// Browsers send no Sec-Fetch-* headers to a plain http: origin other than localhost, and Safari before 16.4 never
	// does. The docs describe what works there, see "Serve the application over https" in gateway.md.
	describe('without Sec-Fetch-Dest', () => {
		const pageLoad = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

		it('should pierce the fragment into a page load that accepts html', async () => {
			const response = await request('/shop/item', { headers: pageLoad });
			expect(response.headers.get('x-web-fragment-id')).toBe('test.shop');
			expect(await response.text()).toContain('<p>shop /shop/item</p>');
		});

		it('should serve the app shell for a page load outside the navigations patterns', async () => {
			const response = await request('/about', { headers: pageLoad });
			expect(response.headers.get('x-web-fragment-id')).toBe('<app-shell>');
		});

		it("should answer the reframed iframe's request with the stub, not the pierced page", async () => {
			// the browser loads the iframe with the Accept header of a page load
			const response = await request('/shop/item?__wf=reframed', { headers: pageLoad });
			expect(await response.text()).toBe('<!doctype html><title>Web Fragments: reframed</title>');
		});

		it("should serve the fragment's html for a soft navigation", async () => {
			const response = await request('/shop/item', {
				headers: { ...pageLoad, 'x-fragment-mode': 'embedded', 'x-web-fragment-id': 'test.shop' },
			});
			expect(response.headers.get('x-web-fragment-id')).toBe('test.shop');
			expect(await response.text()).toContain('<p>shop /shop/item</p>');
		});

		it("should send a fragment's call to it, whatever its path", async () => {
			const response = await request('/api/items', { headers: { accept: '*/*', 'x-web-fragment-id': 'test.cart' } });
			expect(await response.text()).toBe('<p>cart /api/items</p>');
		});

		it.each([
			['/shop-assets/app.js', '<p>shop /shop-assets/app.js</p>'],
			['/__wf/test.cart/app.js', '<p>cart /__wf/test.cart/app.js</p>'],
			['/app.js', 'host'],
		])('should serve the file %s from its owner', async (url, body) => {
			const response = await request(url, { headers: { accept: '*/*' } });
			expect(await response.text()).toBe(body);
		});

		it('should serve a nested iframe in the navigations as a page load, with the app shell', async () => {
			// a known limit: only the reframed iframe marks its url, see specs/request-routing.md#known-limits
			const response = await request('/shop/receipt-preview', { headers: pageLoad });
			expect(response.headers.get('x-web-fragment-id')).toBe('test.shop');
			expect(await response.text()).toContain('<web-fragment fragment-id="test.shop"');
		});

		it("should serve a nested iframe in the fragment's directory", async () => {
			const response = await request('/__wf/test.cart/receipt-preview', { headers: pageLoad });
			expect(await response.text()).toBe('<p>cart /__wf/test.cart/receipt-preview</p>');
		});
	});
});

describe('registerFragment() with routes', () => {
	it('should warn that routePatterns is deprecated, with a link to the migration guide', () => {
		expect(warnings).toContain(
			'Web Fragments gateway warning: the `routePatterns` property in the config of fragment "test.legacy" is' +
				' deprecated and will be removed in 1.0. Use `routes` instead, see' +
				' https://web-fragments.dev/documentation/gateway#migrating-from-routepatterns',
		);
	});

	it('should warn only about routePatterns', () => {
		expect(warnings.match(/Web Fragments gateway warning/g)).toHaveLength(1);
	});

	const register = (config: object) => () =>
		new FragmentGateway().registerFragment({
			fragmentId: 'test.cart',
			endpoint: 'https://cart.example',
			...config,
		});

	it('should throw for a config with both routes and routePatterns', () => {
		expect(register({ routes: {}, routePatterns: [] })).toThrow(
			new TypeError(
				'Web Fragments gateway: the config of fragment "test.cart" has both `routes` and the deprecated' +
					' `routePatterns`. Use only `routes`. See https://web-fragments.dev/documentation/gateway/#routes',
			),
		);
	});

	it.each([
		[{ navigation: [] }, /unknown key "navigation"/],
		[{ data: ['/api/:_*'] }, /unknown key "data"/],
		[[], /must be an object/],
		[{ navigations: '/shop/:_*' }, /`routes.navigations` .* must be a list of route patterns/],
		[{ assets: [42] }, /`routes.assets` .* must be a list of route patterns/],
	])('should throw for routes: %o', (routes, message) => {
		expect(register({ routes })).toThrow(TypeError);
		expect(register({ routes })).toThrow(message);
	});

	it.each(['/:_*', '/*', '*', '/:path+', '/(.*)', '/:_(.*)', '/:_*/'])(
		'should throw for the assets pattern %s, which matches every path',
		(pattern) => {
			expect(register({ routes: { assets: [pattern] } })).toThrow(
				/matches every path, so it would take the files of the app shell and of all other fragments/,
			);
		},
	);

	it.each(['/:_*', '/shop/:_*'])('should accept the navigations pattern %s', (pattern) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(register({ routes: { navigations: [pattern] } })).not.toThrow();
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it.each(['/shop/:_*', '/:lang/assets/:_*', '/favicon.ico', '/:_*?fragment=shop'])(
		'should accept the assets pattern %s',
		(pattern) => {
			expect(register({ routes: { assets: [pattern] } })).not.toThrow();
		},
	);

	it('should accept a config without routes, whose fragment gets only its directory and its own calls', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const gateway = new FragmentGateway();
		gateway.registerFragment({ fragmentId: 'test.cart', endpoint: 'https://cart.example' });
		expect(warn).not.toHaveBeenCalled();
		expect(gateway.matchRequestToFragment('/__wf/test.cart/a.js', undefined, 'asset')?.fragmentId).toBe('test.cart');
		expect(gateway.matchRequestToFragment('/cart', undefined, 'navigation')).toBeNull();
		expect(gateway.matchRequestToFragment('/api/items', 'test.cart', 'data')?.fragmentId).toBe('test.cart');
		warn.mockRestore();
	});
});

describe('routing warnings', () => {
	const endpoint = (name: string) => `https://${name}.example.com`;
	const createGateway = () => {
		const gateway = new FragmentGateway();
		gateway.registerFragment({ fragmentId: 'test.products', endpoint: endpoint('products'), routes: {} });
		gateway.registerFragment({ fragmentId: 'test.checkout-cart', endpoint: endpoint('cart'), routes: {} });
		// one app, registered a second time to show it twice on a page
		gateway.registerFragment({ fragmentId: 'test.checkout-cart-2', endpoint: endpoint('cart'), routes: {} });
		return gateway;
	};
	const warningsOf = (match: (gateway: FragmentGateway) => void) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			match(createGateway());
			return warn.mock.calls.flat().map(String);
		} finally {
			warn.mockRestore();
		}
	};

	it("should warn once per pair about a fragment's call into a sibling's directory, and still send it there", () => {
		const warnings = warningsOf((gateway) => {
			for (const path of ['/__wf/test.products/api/items', '/__wf/test.products/api/other']) {
				const fragment = gateway.matchRequestToFragment(path, 'test.checkout-cart', 'data');
				expect(fragment?.fragmentId).toBe('test.products');
			}
		});
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(
			'Web Fragments gateway warning: the fragment "test.checkout-cart" requested' +
				' "/__wf/test.products/api/items", which belongs to the fragment "test.products".' +
				' Fragments should not send requests to each other. This will be a 400 in 1.0.',
		);
	});

	it.each([
		['files that <script> and <link> load, which carry no header', 'test.products', undefined, 'asset'],
		['a call of the same app registered under another id', 'test.checkout-cart', 'test.checkout-cart-2', 'data'],
		["a fragment's call into its own directory", 'test.products', 'test.products', 'data'],
	] as const)('should not warn about %s', (_, directory, requestFragmentId, requestType) => {
		const warnings = warningsOf((gateway) =>
			gateway.matchRequestToFragment(`/__wf/${directory}/a.js`, requestFragmentId, requestType),
		);
		expect(warnings).toEqual([]);
	});

	it('should also warn about a sibling call from a fragment with routePatterns', () => {
		const warnings = warningsOf((gateway) => {
			gateway.registerFragment({ fragmentId: 'test.legacy', endpoint: endpoint('legacy'), routePatterns: ['/legacy'] });
			gateway.matchRequestToFragment('/__wf/test.products/api', 'test.legacy', 'data');
		});
		expect(warnings.at(-1)).toContain('the fragment "test.legacy" requested "/__wf/test.products/api"');
	});

	it.each(['data', 'soft-navigation'] as const)(
		'should not match a %s request that names an unknown fragment, and leave the 404 to the middleware',
		(requestType) => {
			const warnings = warningsOf((gateway) => {
				expect(gateway.matchRequestToFragment('/api/items', 'test.cart-3', requestType)).toBeNull();
				expect(gateway.isUnknownFragmentRequest('/api/items', 'test.cart-3', requestType)).toBe(true);
			});
			expect(warnings).toEqual([]);
		},
	);

	it.each([
		['a request without the header', '/api/items', undefined, 'data'],
		['a request type that never carries the header', '/a.js', 'test.cart-3', 'asset'],
		["a request in a fragment's directory", '/__wf/test.products/api', 'test.cart-3', 'data'],
	] as const)(
		'should not treat %s as one that names an unknown fragment',
		(_, path, requestFragmentId, requestType) => {
			const warnings = warningsOf((gateway) =>
				expect(gateway.isUnknownFragmentRequest(path, requestFragmentId, requestType)).toBe(false),
			);
			expect(warnings).toEqual([]);
		},
	);

	describe('while a fragment uses routePatterns', () => {
		const withLegacy = (gateway: FragmentGateway) => {
			gateway.registerFragment({ fragmentId: 'test.a', endpoint: endpoint('a'), routePatterns: ['/shared'] });
			gateway.registerFragment({ fragmentId: 'test.b', endpoint: endpoint('b'), routes: { assets: ['/shared'] } });
			return gateway;
		};

		it.each(['data', 'soft-navigation'] as const)(
			'should route a %s request that names an unknown fragment by its path, and warn once per id',
			(requestType) => {
				const warnings = warningsOf((gateway) => {
					withLegacy(gateway);
					expect(gateway.isUnknownFragmentRequest('/api/items', 'test.cart-3', requestType)).toBe(false);
					expect(gateway.matchRequestToFragment('/api/items', 'test.cart-3', requestType)).toBeNull();
					gateway.matchRequestToFragment('/api/other', 'test.cart-3', requestType);
				}).filter((warning) => !warning.includes('`routePatterns` property'));
				expect(warnings).toEqual([
					expect.stringContaining(
						'Web Fragments gateway warning: a request for "/api/items" names fragment "test.cart-3" in its' +
							" X-Web-Fragment-Id header, but no fragment is registered with this id. It's routed by its path" +
							' instead, and may not reach the fragment. Register a fragment for every `fragment-id` that is' +
							' used in a page. Once no fragment uses `routePatterns`, and in 1.0, it will be a 404.',
					),
				]);
			},
		);

		it('should warn about an unknown id only once, without the warning about several matches', () => {
			const warnings = warningsOf((gateway) => {
				withLegacy(gateway);
				expect(gateway.matchRequestToFragment('/shared', 'test.cart-3', 'data')?.fragmentId).toBe('test.a');
			}).filter((warning) => !warning.includes('`routePatterns` property'));
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain('no fragment is registered with this id');
		});
	});
});

describe('requests that name an unknown fragment, in a gateway whose fragments all use routes', () => {
	const routesOnly = new FragmentGateway();
	routesOnly.registerFragment({
		fragmentId: 'test.shop',
		endpoint: answer('shop'),
		routes: { navigations: ['/shop/:_*'], assets: ['/shop-assets/:_*'] },
	});
	let routesOnlyServer: http.Server;
	beforeAll(async () => {
		const app = connect();
		const webFragments = getNodeMiddleware(routesOnly);
		app.use((request, response, next) => void webFragments(request, response, next));
		app.use((_request, response) => response.end('host'));
		routesOnlyServer = http.createServer(app).listen(0, '127.0.0.1');
		await once(routesOnlyServer, 'listening');
	});
	afterAll(() => void routesOnlyServer.close());

	const routesOnlyEnvironments = {
		node: (url: string, init?: RequestInit) =>
			fetch(`http://127.0.0.1:${(routesOnlyServer.address() as AddressInfo).port}${url}`, init),
		web: (url: string, init?: RequestInit) =>
			getWebMiddleware(routesOnly)(
				new Request(new URL(url, 'http://shop.example'), init),
				async () => new Response('host'),
			),
	};

	describe.each(Object.entries(routesOnlyEnvironments))('(%s)', (_, request) => {
		it.each([
			['a call', { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.shop-2' }, '/shop-assets/data.json'],
			[
				'a soft navigation',
				{ 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded', 'x-web-fragment-id': 'test.shop-2' },
				'/shop/item',
			],
		])('should answer %s with a 404, also where a pattern matches', async (_, headers, url) => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const response = await request(url, { headers });
			expect(response.status).toBe(404);
			expect(await response.text()).toBe(
				'No fragment is registered with the id "test.shop-2", which the X-Web-Fragment-Id header of this' +
					' request names. Register a fragment for every `fragment-id` that is used in a page.',
			);
			// a cache must not answer the fragment's or the app shell's request for the same url with it
			expect(response.headers.get('vary')).toContain('x-web-fragment-id');
			expect(warn).not.toHaveBeenCalled();
			warn.mockRestore();
		});

		it('should not affect requests without the header', async () => {
			const response = await request('/api/items', { headers: { 'sec-fetch-dest': 'empty' } });
			expect(await response.text()).toBe('host');
		});

		it("should send a request in a fragment's directory by its path", async () => {
			const response = await request('/__wf/test.shop/api', {
				headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.shop-2' },
			});
			expect(await response.text()).toBe('<p>shop /__wf/test.shop/api</p>');
		});
	});
});

describe("the app's headers on Node.js", () => {
	it.each([
		['an object', Object.freeze({ Vary: 'Accept' })],
		['a list', Object.freeze(['Vary', 'Accept'])],
	])('should not be changed when writeHead() gets them as %s', async (_, headers) => {
		const webFragments = getNodeMiddleware(gateway);
		const ownServer = http
			.createServer((request, response) => {
				void webFragments(request, response, () =>
					response.writeHead(200, headers as http.OutgoingHttpHeaders).end('host'),
				);
			})
			.listen(0, '127.0.0.1');
		await once(ownServer, 'listening');
		try {
			const { port } = ownServer.address() as AddressInfo;
			const response = await fetch(`http://127.0.0.1:${port}/app`, { headers: { 'sec-fetch-dest': 'empty' } });
			expect(response.headers.get('vary')).toBe('Accept, sec-fetch-dest, x-web-fragment-id');
		} finally {
			ownServer.close();
		}
	});
});
