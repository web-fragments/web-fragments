import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	FragmentGateway,
	type FragmentConfig,
	type FragmentMiddlewareOptions,
} from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

interface AppShell {
	delay?: number;
	status?: number;
	headers?: Record<string, string>;
}

// a real server, because getNodeMiddleware() doesn't send its requests with fetch()
let respond: http.RequestListener;
const fragmentServer = http.createServer((req, res) => respond(req, res));
let endpoint: string;

const respondWithCart =
	(delay = 0, headers: Record<string, string> = {}): http.RequestListener =>
	(_req, res) =>
		void setTimeout(() => res.writeHead(200, { 'content-type': 'text/html', ...headers }).end('<p>cart</p>'), delay);

beforeAll(async () => {
	await new Promise<void>((resolve) => fragmentServer.listen(0, '127.0.0.1', resolve));
	endpoint = `http://127.0.0.1:${(fragmentServer.address() as AddressInfo).port}`;
});

afterAll(() => {
	fragmentServer.close();
	fragmentServer.closeAllConnections();
});

const NAVIGATION = { 'sec-fetch-dest': 'document' };

type RequestPath = (
	path: string,
	headers: Record<string, string>,
	options?: FragmentMiddlewareOptions,
	fragment?: Partial<FragmentConfig>,
	appShell?: AppShell,
) => Promise<Response>;

function createGateway(fragment: Partial<FragmentConfig> = {}) {
	const gateway = new FragmentGateway();
	gateway.registerFragment({ fragmentId: 'test.cart', routePatterns: ['/cart'], endpoint, ...fragment });
	return gateway;
}

const requestWebMiddleware: RequestPath = (path, headers, options, fragment, appShell = {}) =>
	getWebMiddleware(createGateway(fragment), options)(new Request(`http://localhost${path}`, { headers }), async () => {
		await sleep(appShell.delay ?? 0);
		return new Response('<body>app shell</body>', {
			status: appShell.status,
			headers: { 'content-type': 'text/html', ...appShell.headers },
		});
	});

const requestNodeMiddleware: RequestPath = async (path, headers, options, fragment, appShell = {}) => {
	const app = express();
	app.use(getNodeMiddleware(createGateway(fragment), options));
	app.use((_req, res) => {
		setTimeout(
			() =>
				res
					.status(appShell.status ?? 200)
					.set(appShell.headers ?? {})
					.type('html')
					.send('<body>app shell</body>'),
			appShell.delay ?? 0,
		);
	});
	const server = http.createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		const { port } = server.address() as AddressInfo;
		// not fetch(), which doesn't let scripts set Sec-Fetch-Dest
		return await new Promise<Response>((resolve, reject) => {
			http
				.get({ host: '127.0.0.1', port, path, headers }, (res) => {
					let body = '';
					res.setEncoding('utf8');
					res.on('data', (chunk: string) => (body += chunk));
					res.on('end', () =>
						resolve(new Response(body, { status: res.statusCode, headers: res.headers as Record<string, string> })),
					);
					res.on('error', reject);
				})
				.on('error', reject);
		});
	} finally {
		server.close();
		server.closeAllConnections();
	}
};

/** The metrics of a response by name, in milliseconds. */
function durations(response: Response): Record<string, number> {
	const header = response.headers.get('server-timing') ?? '';
	return Object.fromEntries(
		[...header.matchAll(/([\w-]+);dur=([\d.]+)/g)].map(([, name, duration]) => [name, Number(duration)]),
	);
}

const names = (response: Response) => Object.keys(durations(response)).sort();

for (const [name, request] of [
	['getWebMiddleware()', requestWebMiddleware],
	['getNodeMiddleware()', requestNodeMiddleware],
] as const) {
	describe(`${name}: Server-Timing`, () => {
		beforeEach(() => {
			// the setup file mocks fetch(), but these tests have a real server
			vi.stubGlobal('fetch', fetchMock.unpatchedFetch);
			vi.spyOn(console, 'error').mockImplementation(() => {});
			respond = respondWithCart();
		});

		afterEach(() => {
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		});

		it('should be sent in development mode, and in production mode only if it is turned on', async () => {
			for (const [options, isSent] of [
				[undefined, false],
				[{ mode: 'production' }, false],
				[{ mode: 'production', serverTiming: true }, true],
				[{ mode: 'development' }, true],
				[{ mode: 'development', serverTiming: false }, false],
			] as const) {
				const response = await request('/cart', NAVIGATION, options);
				expect(response.headers.has('server-timing'), JSON.stringify(options)).toBe(isSent);
			}
		});

		it('should say how long a page waited for a fragment that is slower than the app shell', async () => {
			respond = respondWithCart(200);
			const response = await request('/cart', NAVIGATION, { serverTiming: true }, {}, { delay: 50 });

			expect(await response.text()).toContain('<p>cart</p>');
			expect(names(response)).toEqual(['wf-fragment', 'wf-shell', 'wf-wait']);
			const timings = durations(response);
			expect(timings['wf-shell']).toBeGreaterThanOrEqual(45);
			expect(timings['wf-fragment']).toBeGreaterThanOrEqual(195);
			expect(timings['wf-wait']).toBeGreaterThan(0);
			// both requests start together, so the page doesn't wait for the whole time of the fragment
			expect(timings['wf-wait']).toBeLessThan(timings['wf-fragment'] - 40);
			expect(response.headers.get('server-timing')).toMatch(/wf-fragment;dur=[\d.]+;desc="test\.cart"/);
		});

		it('should not count the time of an app shell that is slower than the fragment as waiting', async () => {
			const response = await request('/cart', NAVIGATION, { serverTiming: true }, {}, { delay: 200 });

			const timings = durations(response);
			expect(timings['wf-shell']).toBeGreaterThanOrEqual(195);
			expect(timings['wf-fragment']).toBeLessThan(timings['wf-shell']);
			expect(timings['wf-wait']).toBeLessThan(timings['wf-shell']);
		});

		it('should have only the app shell on a page without a pierced fragment', async () => {
			const notPierced = await request('/cart', NAVIGATION, { serverTiming: true }, { piercing: false });
			expect(names(notPierced)).toEqual(['wf-shell']);

			respond = respondWithCart(100);
			const failedShell = await request('/cart', NAVIGATION, { serverTiming: true }, {}, { status: 500 });
			expect(failedShell.status).toBe(500);
			expect(names(failedShell)).toEqual(['wf-shell']);
		});

		it('should not be added to a page that matches no fragment', async () => {
			const response = await request('/', NAVIGATION, { serverTiming: true });

			expect(response.headers.has('server-timing')).toBe(false);
		});

		it('should be added to soft navigations, data requests and assets', async () => {
			for (const headers of [
				{ 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' },
				{ 'sec-fetch-dest': 'empty' },
				{ 'sec-fetch-dest': 'image' },
			]) {
				const response = await request('/cart', headers, { serverTiming: true });
				expect(names(response), JSON.stringify(headers)).toEqual(['wf-fragment']);
			}
		});

		it('should have the time of an endpoint function that chooses where to send the request', async () => {
			const chooseOrigin = async () => {
				await sleep(50);
				return endpoint;
			};
			const response = await request('/cart', NAVIGATION, { serverTiming: true }, { endpoint: chooseOrigin });

			const timings = durations(response);
			expect(timings['wf-endpoint']).toBeGreaterThanOrEqual(45);
			expect(timings['wf-fragment']).toBeGreaterThanOrEqual(timings['wf-endpoint']);
		});

		it('should count an endpoint function that answers the request itself as the fragment', async () => {
			const answer = () => new Response('<p>cart</p>', { headers: { 'content-type': 'text/html' } });
			const response = await request('/cart', NAVIGATION, { serverTiming: true }, { endpoint: answer });

			expect(names(response)).toEqual(['wf-fragment', 'wf-shell', 'wf-wait']);
		});

		it('should show that the fragment failed, without the reason', async () => {
			for (const fail of [
				(_req, res) => void res.writeHead(500).end('secret'),
				(req) => void req.socket.destroy(),
			] satisfies http.RequestListener[]) {
				respond = fail;
				const response = await request('/cart', NAVIGATION, { serverTiming: true });

				expect(names(response)).toEqual(['wf-fallback', 'wf-fragment', 'wf-shell', 'wf-wait']);
				expect(response.headers.get('server-timing')).not.toContain('secret');
				expect(response.headers.get('server-timing')).not.toContain(endpoint);
			}
		});

		it('should be added to a response that replaces the page', async () => {
			respond = (_req, res) => void res.writeHead(500).end();
			const response = await request(
				'/cart',
				NAVIGATION,
				{ serverTiming: true },
				{
					// Response.redirect() has immutable headers, like a response of fetch()
					onEndpointFetchError: () => ({
						response: Response.redirect('http://localhost/login', 302),
						overrideResponse: true,
					}),
				},
			);

			expect(response.status).toBe(302);
			expect(response.headers.get('location')).toBe('http://localhost/login');
			expect(names(response)).toEqual(['wf-fallback', 'wf-fragment', 'wf-shell', 'wf-wait']);
		});

		it('should keep the metrics of the app shell and the forwarded ones of the fragment', async () => {
			respond = respondWithCart(0, { 'server-timing': 'cart-db;dur=7' });
			const response = await request(
				'/cart',
				NAVIGATION,
				{ serverTiming: true },
				{ forwardFragmentHeaders: ['server-timing'] },
				{ headers: { 'server-timing': 'db;dur=5' } },
			);

			expect(durations(response)).toMatchObject({ db: 5, 'cart-db': 7 });
			expect(names(response)).toEqual(['cart-db', 'db', 'wf-fragment', 'wf-shell', 'wf-wait']);
		});

		it('should not be added to the document of the fragment realm, which is cached', async () => {
			const response = await request('/cart?__wf=reframed', { 'sec-fetch-dest': 'iframe' }, { serverTiming: true });

			expect(response.headers.has('server-timing')).toBe(false);
		});
	});
}
