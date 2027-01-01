import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	FragmentGateway,
	type FragmentConfig,
	type FragmentMiddlewareOptions,
} from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';

const GENERIC_ERROR = 'Sorry, something went wrong';
const DUPLICATE_ERROR = 'contains more than one bound';
const CART = '<web-fragment fragment-id="test.cart"></web-fragment>';

// a real server, because getNodeMiddleware() doesn't send its requests with fetch()
let respond: http.RequestListener;
const fragmentServer = http.createServer((req, res) => respond(req, res));
let endpoint: string;

const respondWithCart: http.RequestListener = (_req, res) => {
	res.writeHead(200, { 'content-type': 'text/html' }).end('<p>cart</p>');
};
const respondWithError: http.RequestListener = (_req, res) => {
	res.writeHead(500, { 'content-type': 'text/html' }).end('secret error page');
};
const closeConnection: http.RequestListener = (req) => {
	req.socket.destroy();
};

beforeAll(async () => {
	await new Promise<void>((resolve) => fragmentServer.listen(0, '127.0.0.1', resolve));
	endpoint = `http://127.0.0.1:${(fragmentServer.address() as AddressInfo).port}`;
});

afterAll(() => {
	fragmentServer.close();
	fragmentServer.closeAllConnections();
});

function createGateway(onEndpointFetchError?: FragmentConfig['onEndpointFetchError']) {
	const gateway = new FragmentGateway();
	gateway.registerFragment({
		fragmentId: 'test.cart',
		routes: { navigations: ['/cart'], assets: ['/cart'] },
		endpoint,
		onEndpointFetchError,
	});
	return gateway;
}

/** Requests /cart from an app with the given middleware options, or without any. */
type RequestCart = (appShellBody: string, options?: FragmentMiddlewareOptions) => Promise<string>;

const requestCartFromWebMiddleware: RequestCart = async (appShellBody, options) => {
	const response = await getWebMiddleware(createGateway(), options)(
		new Request('http://localhost/cart', { headers: { 'sec-fetch-dest': 'document' } }),
		async () => new Response(`<body>${appShellBody}</body>`, { headers: { 'content-type': 'text/html' } }),
	);
	return response.text();
};

const requestCartFromNodeMiddleware: RequestCart = async (appShellBody, options) => {
	const app = express();
	app.use(getNodeMiddleware(createGateway(), options));
	app.use((_req, res) => void res.type('html').send(`<body>${appShellBody}</body>`));
	const server = http.createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		const { port } = server.address() as AddressInfo;
		return await new Promise<string>((resolve, reject) => {
			http
				.get({ host: '127.0.0.1', port, path: '/cart', headers: { 'sec-fetch-dest': 'document' } }, (res) => {
					let html = '';
					res.setEncoding('utf8');
					res.on('data', (chunk: string) => (html += chunk));
					res.on('end', () => resolve(html));
					res.on('error', reject);
				})
				.on('error', reject);
		});
	} finally {
		server.close();
		server.closeAllConnections();
	}
};

for (const [name, requestCart] of [
	['getWebMiddleware()', requestCartFromWebMiddleware],
	['getNodeMiddleware()', requestCartFromNodeMiddleware],
] as const) {
	describe(`${name}: mode`, () => {
		beforeEach(() => {
			// the setup file mocks fetch(), but these tests have a real server
			vi.stubGlobal('fetch', fetchMock.unpatchedFetch);
			vi.spyOn(console, 'error').mockImplementation(() => {});
		});

		afterEach(() => {
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		});

		for (const [description, options] of [
			['without options', undefined],
			['with options that have no mode', { additionalHeaders: { 'x-test': '1' } }],
			['in production mode', { mode: 'production' }],
		] as const) {
			it(`should not reveal why a fragment failed ${description}`, async () => {
				respond = respondWithError;
				const errorResponseHtml = await requestCart(CART, options);

				respond = closeConnection;
				const exceptionHtml = await requestCart(CART, options);

				for (const html of [errorResponseHtml, exceptionHtml]) {
					expect(html).toContain(GENERIC_ERROR);
					expect(html).not.toContain(endpoint);
					expect(html).not.toContain('secret');
					expect(html).not.toContain('Internal exception');
				}
			});

			it(`should log why a fragment failed ${description}`, async () => {
				respond = respondWithError;
				await requestCart(CART, options);
				expect(console.error).toHaveBeenCalledExactlyOnceWith(
					'WF Gateway: fragment "test.cart" answered GET /cart with HTTP 500',
				);

				vi.mocked(console.error).mockClear();
				respond = closeConnection;
				await requestCart(CART, options);
				expect(console.error).toHaveBeenCalledExactlyOnceWith(
					'WF Gateway: couldn\'t fetch fragment "test.cart" for GET /cart',
					expect.any(Error),
				);
			});

			it(`should only log an error about a duplicate fragment ${description}`, async () => {
				respond = respondWithCart;

				expect(await requestCart(CART + CART, options)).not.toContain(DUPLICATE_ERROR);
				expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(DUPLICATE_ERROR));
			});
		}

		it('should show why a fragment failed in development mode', async () => {
			respond = respondWithError;
			const errorResponseHtml = await requestCart(CART, { mode: 'development' });
			expect(errorResponseHtml).toContain(endpoint);
			expect(errorResponseHtml).toContain('secret error page');
			expect(console.error).toHaveBeenCalledExactlyOnceWith(
				'WF Gateway: fragment "test.cart" answered GET /cart with HTTP 500',
			);

			respond = closeConnection;
			const exceptionHtml = await requestCart(CART, { mode: 'development' });
			expect(exceptionHtml).toContain('Internal exception: TypeError: fetch failed');
			expect(exceptionHtml).toMatch(/Caused by: \w*Error: /);
		});

		it('should show an error about a duplicate fragment in development mode', async () => {
			respond = respondWithCart;

			expect(await requestCart(CART + CART, { mode: 'development' })).toContain(DUPLICATE_ERROR);
		});
	});
}

it('should not log an error response that onEndpointFetchError handles', async () => {
	vi.stubGlobal('fetch', fetchMock.unpatchedFetch);
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		respond = respondWithError;
		const gateway = createGateway(() => ({
			response: new Response('<p>handled</p>', { headers: { 'content-type': 'text/html' } }),
		}));
		const response = await getWebMiddleware(gateway)(
			new Request('http://localhost/cart', { headers: { 'sec-fetch-dest': 'document' } }),
			async () => new Response(`<body>${CART}</body>`, { headers: { 'content-type': 'text/html' } }),
		);

		expect(await response.text()).toContain('<p>handled</p>');
		expect(consoleError).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
		consoleError.mockRestore();
	}
});
