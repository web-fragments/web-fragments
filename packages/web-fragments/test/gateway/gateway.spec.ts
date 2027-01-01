// cspell:ignore dont
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { FragmentGateway, type FragmentConfig } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';
import { WF_DOCUMENT_STYLES, WF_HOST_STYLES } from '../../src/gateway/default-styles';
import { WF_DOCUMENT_STYLES as ELEMENTS_WF_DOCUMENT_STYLES } from '../../src/elements/default-styles';
import connect from 'connect';
import express from 'express';
import http from 'node:http';
import stream from 'node:stream';
import streamWeb from 'node:stream/web';
import streamConsumers from 'node:stream/consumers';

// what <web-fragment-host> sends for a soft navigation; a fetch() without X-Fragment-Mode is a data request
const SOFT_NAV_HEADERS = { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' };

// The other tests interpolate the constants, so pin their exact content here once.
describe('default styles', () => {
	it('should keep the display defaults in the lowest layer and wf-head unlayered', () => {
		expect(WF_DOCUMENT_STYLES).toBe(
			'@layer web-fragments-defaults { wf-document, wf-html, wf-body { display: block; } }wf-head { display: none; }',
		);
		expect(WF_HOST_STYLES).toBe(
			'@layer web-fragments-defaults { web-fragment, web-fragment-host { display: block; } }',
		);
	});

	it('should match the copy used by the elements', () => {
		expect(WF_DOCUMENT_STYLES).toBe(ELEMENTS_WF_DOCUMENT_STYLES);
	});
});

describe('deprecated onSsrFetchError', () => {
	let warn: MockInstance<typeof console.warn>;

	beforeEach(() => {
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		warn.mockRestore();
	});

	const fallback = (text: string) => () => ({
		response: new Response(`<p>${text}</p>`, { headers: { 'content-type': 'text/html' } }),
	});

	/** Registers a fragment whose endpoint always fails, and requests a page that it's pierced into. */
	async function requestFailedFragment(
		handlers: Pick<FragmentConfig, 'onEndpointFetchError' | 'onSsrFetchError'>,
	): Promise<string> {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.cart',
			routes: { navigations: ['/cart/:_*'], assets: ['/cart/:_*'] },
			endpoint: async () => new Response('broken', { status: 500 }),
			...handlers,
		});
		const response = await getWebMiddleware(gateway, { mode: 'production' })(
			new Request('http://localhost/cart', { headers: { 'sec-fetch-dest': 'document' } }),
			async () => new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }),
		);
		return response.text();
	}

	it('should still handle a failed fragment, and log a warning', async () => {
		const html = await requestFailedFragment({ onSsrFetchError: fallback('old handler') });

		expect(html).toContain('app shell');
		expect(html).toContain('<p>old handler</p>');
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain(
			"You're using the deprecated `onSsrFetchError` property in the fragment config for fragment with id" +
				' "test.cart". Please use `onEndpointFetchError` instead. `onSsrFetchError` will be removed in 1.0.',
		);
	});

	it('should not log a warning for onEndpointFetchError', async () => {
		const html = await requestFailedFragment({ onEndpointFetchError: fallback('new handler') });

		expect(html).toContain('<p>new handler</p>');
		expect(warn).not.toHaveBeenCalled();
	});

	it('should use onEndpointFetchError if both are set, and still log the warning', async () => {
		const html = await requestFailedFragment({
			onSsrFetchError: fallback('old handler'),
			onEndpointFetchError: fallback('new handler'),
		});

		expect(html).toContain('<p>new handler</p>');
		expect(html).not.toContain('old handler');
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('deprecated `onSsrFetchError` property');
	});
});

describe('deprecated iframeHeaders', () => {
	let warn: MockInstance<typeof console.warn>;

	beforeEach(() => {
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		warn.mockRestore();
	});

	/** Registers a fragment, and requests the stub document of its reframed iframe. */
	async function requestReframedIframe(
		headers: Pick<FragmentConfig, 'fragmentRealmHeaders' | 'iframeHeaders'>,
	): Promise<Response> {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.cart',
			routes: { navigations: ['/cart/:_*'] },
			endpoint: 'http://cart.test:1234',
			...headers,
		});
		return getWebMiddleware(gateway)(
			new Request('http://localhost/cart?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
			() => Promise.reject(new Error('unexpected app shell request')),
		);
	}

	it('should still add the headers to the response for the reframed iframe, and log a warning', async () => {
		const response = await requestReframedIframe({ iframeHeaders: { 'x-frame-options': 'SAMEORIGIN' } });

		expect(await response.text()).toContain('Web Fragments: reframed');
		expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain(
			"You're using the deprecated `iframeHeaders` property in the fragment config for fragment with id" +
				' "test.cart". Please use `fragmentRealmHeaders` instead. `iframeHeaders` will be removed in 1.0.',
		);
	});

	it('should not log a warning for fragmentRealmHeaders', async () => {
		const response = await requestReframedIframe({ fragmentRealmHeaders: { 'x-frame-options': 'SAMEORIGIN' } });

		expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
		expect(warn).not.toHaveBeenCalled();
	});

	it('should use only fragmentRealmHeaders if both are set, and still log the warning', async () => {
		const response = await requestReframedIframe({
			iframeHeaders: { 'x-frame-options': 'DENY', 'x-old': 'old' },
			fragmentRealmHeaders: { 'x-frame-options': 'SAMEORIGIN' },
		});

		expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
		expect(response.headers.has('x-old')).toBe(false);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('deprecated `iframeHeaders` property');
	});

	it('should use the own headers of a fragment whose config is spread from a registered one', async () => {
		const gateway = new FragmentGateway();
		const cart: FragmentConfig = {
			fragmentId: 'test.cart',
			routePatterns: ['/cart'],
			endpoint: 'http://cart.test:1234',
			iframeHeaders: { 'content-security-policy': "script-src 'self'" },
		};
		gateway.registerFragment(cart);
		gateway.registerFragment({
			...cart,
			fragmentId: 'test.shop',
			routePatterns: ['/shop'],
			iframeHeaders: { 'content-security-policy': "script-src 'none'" },
		});

		const response = await getWebMiddleware(gateway)(
			new Request('http://localhost/shop?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
			() => Promise.reject(new Error('unexpected app shell request')),
		);
		expect(response.headers.get('content-security-policy')).toBe("script-src 'none'");
	});
});

describe('stubAllIframes middleware option (deprecated)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function middleware(options: { stubAllIframes?: boolean }) {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.foo',
			routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
			endpoint: 'http://foo.test:1234',
		});
		const webMiddleware = getWebMiddleware(gateway, options);
		return (request: Request) =>
			webMiddleware(request, () => Promise.reject(new Error('unexpected app shell request')));
	}

	it('should serve the stub to an iframe request without the marker, and warn once that the option is deprecated', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const request = middleware({ stubAllIframes: true });

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('`stubAllIframes` middleware option is deprecated');

		const response = await request(
			new Request('http://localhost/foo/page', { headers: { 'sec-fetch-dest': 'iframe' } }),
		);
		expect(await response.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
		expect(response.headers.get('x-web-fragment-id')).toBe('test.foo');

		const markedResponse = await request(
			new Request('http://localhost/foo/page?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
		);
		expect(await markedResponse.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('should not warn when the option is off', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		middleware({ stubAllIframes: false });
		middleware({});
		expect(warn).not.toHaveBeenCalled();
	});
});

// comment out some environments if you want to focus on testing just one or a few
const environments = [];
environments.push('web');
environments.push('connect');
environments.push('express');
environments.push('service-worker');

for (const environment of environments) {
	describe(`${environment} middleware`, () => {
		/**
		 * @param request A request to test
		 * @param hostResponse A response that should be served as if it came from the legacy host
		 */
		let testRequest: (request: Request, hostResponse?: Response) => Promise<Response>;
		let customFragmentBarOnEndpointFetchError:
			| ((req: Request, responseOrError: Response | Error) => Promise<{ response: Response }>)
			| null = null;
		// what the fragment-configurable-fetcher endpoint returns
		let configurableFetcherResponse: (request: Request) => Response | Promise<Response> = () => new Response('');
		// the endpoint of fragment-endpoint-function, and the last error its onEndpointFetchError was called with
		let endpointFunction: Extract<FragmentConfig['endpoint'], Function> = () => new Response('');
		let endpointFunctionError: Response | Error | null = null;
		/**
		 * The url that the gateway fetches a fragment's URL endpoint from. The tests mock the responses of made-up origins
		 * such as http://foo.test:1234. The web middleware calls fetch(), which is mocked. The node middleware makes a real
		 * request, so in the node environments each origin is a server that answers with the mocked response.
		 */
		let endpointOf: (origin: string) => string = (origin) => origin;
		// These environments call the web middleware directly. The others go through an HTTP server and the node middleware.
		const isWebMiddleware = environment === 'web' || environment === 'service-worker';
		// On Node.js the gateway asks for html it rewrites only in encodings it can decode, so the response varies on it.
		const REWRITTEN_VARY = isWebMiddleware ? '' : 'Accept-Encoding, ';
		let originServers: http.Server[] = [];
		/** The host that the test requests reach the gateway at. */
		const testHost = () => (server ? `127.0.0.1:${server.address()!.port}` : 'localhost');

		/** The html of the default error, without the response headers that only the origin servers and the node middleware add. */
		const errorHtml = async (response: Response) =>
			(await response.text()).replace(/(?<=<code>|\n)date: .*\n/, '').replace(/\nvary: Accept-Encoding(?=\n|<)/, '');

		async function startOriginServer(origin: string): Promise<string> {
			const originServer = http.createServer(
				(req, res) =>
					void (async () => {
						const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
						const headers = new Headers();
						for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);

						let response: Response;
						try {
							response = await fetch(
								new Request(origin + req.url, {
									method: req.method,
									headers,
									body: hasBody ? (stream.Readable.toWeb(req) as ReadableStream) : undefined,
									duplex: hasBody ? 'half' : undefined,
								} as RequestInit),
							);
						} catch {
							// an origin that can't be reached
							res.destroy();
							return;
						}

						// the gateway aborts the request when its own client disconnects
						if (res.destroyed) return;

						// send the mocked response as it is: the body isn't encoded or decoded on the way
						res.writeHead(response.status, response.statusText, [...response.headers].flat());
						if (response.body && req.method !== 'HEAD') {
							stream.pipeline(stream.Readable.fromWeb(response.body as streamWeb.ReadableStream<any>), res, () => {});
						} else {
							res.end();
						}
					})(),
			);
			originServers.push(originServer);
			// one address, since on all of them another program can already have the same port on `::1`
			await new Promise<void>((resolve) => originServer.listen(0, '127.0.0.1', resolve));
			return `http://127.0.0.1:${(originServer.address() as { port: number }).port}`;
		}

		if (!isWebMiddleware) {
			// The node middleware calls fetch() too. Its requests to the origin servers are real ones, and only what these
			// servers ask for is mocked. Not stubbed with vi.stubGlobal(), since some tests call vi.unstubAllGlobals().
			const mockedFetch = globalThis.fetch;
			beforeAll(() => {
				const fetchFromOriginServer = (input: RequestInfo | URL, init?: RequestInit) => {
					const url = input instanceof Request ? input.url : String(input);
					const isOriginServer = originServers.some(
						(originServer) => new URL(url).port === String((originServer.address() as { port: number } | null)?.port),
					);
					return (isOriginServer ? fetchMock.unpatchedFetch : mockedFetch)(input, init);
				};
				globalThis.fetch = Object.assign(fetchFromOriginServer, { unpatchedFetch: fetchMock.unpatchedFetch });
			});
			afterAll(() => {
				globalThis.fetch = mockedFetch;
			});
		}

		if (environment === 'service-worker') {
			// Node.js has no ServiceWorkerGlobalScope: pretend that globalThis is one, so the web middleware behaves as it
			// does in a Service Worker. Not stubbed with vi.stubGlobal(), since some tests call vi.unstubAllGlobals().
			beforeAll(() => {
				Object.defineProperty(globalThis, 'ServiceWorkerGlobalScope', {
					configurable: true,
					value: class ServiceWorkerGlobalScope {
						static [Symbol.hasInstance](instance: unknown) {
							return instance === globalThis;
						}
					},
				});
				// the app's origin, which the test requests use
				Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'http://localhost' } });
				// a real Service Worker has a registration, unlike Cloudflare Workers, whose global is a ServiceWorkerGlobalScope too
				Object.defineProperty(globalThis, 'registration', { configurable: true, value: {} });
			});
			afterAll(() => {
				delete (globalThis as { ServiceWorkerGlobalScope?: unknown }).ServiceWorkerGlobalScope;
				delete (globalThis as { location?: unknown }).location;
				delete (globalThis as { registration?: unknown }).registration;
			});
		}

		describe(`app shell requests`, () => {
			it(`should serve requests from the app shell when no fragments matched`, async () => {
				mockShellAppResponse(new Response('<p>hello world</p>'));

				const response = await testRequest(new Request('http://localhost/'));

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('<p>hello world</p>');
				expect(response.headers.get('x-web-fragment-id')).toBe('<app-shell>');

				// make one more request to a different non-fragment path
				mockShellAppResponse(new Response('<p>hello moon</p>'));

				const response2 = await testRequest(new Request('http://localhost/not-a-fragment-path'));

				expect(response2.status).toBe(200);
				expect(await response2.text()).toBe('<p>hello moon</p>');
				expect(response2.headers.get('x-web-fragment-id')).toBe('<app-shell>');
			});

			it('should serve an error response from the app shell as is', async () => {
				mockShellAppResponse(
					new Response('<html><body>app shell no bueno 😢</body></html>', { status: 500, statusText: 'no bueno' }),
				);

				const response = await testRequest(new Request('http://localhost/'));

				expect(response.status).toBe(500);
				expect(response.statusText).toBe('no bueno');
				expect(await response.text()).toBe('<html><body>app shell no bueno 😢</body></html>');

				// make one more request to a different non-fragment path
				mockShellAppResponse(new Response('<html><body>does not exist here! 👻</body></html>', { status: 404 }));

				const response404 = await testRequest(new Request('http://localhost/not-here'));

				expect(response404.status).toBe(404);
				expect(await response404.text()).toBe('<html><body>does not exist here! 👻</body></html>');
			});

			it('should serve a redirect response from the app shell as is', async () => {
				mockShellAppResponse(new Response(null, { status: 302, statusText: 'Found', headers: { location: '/foo' } }));

				const response = await testRequest(new Request('http://localhost/'));

				expect(response.status).toBe(302);
				expect(response.statusText).toBe('Found');
				expect(response.headers.get('location')).toBe('/foo');

				// make one more request to a different non-fragment path
				mockShellAppResponse(new Response(null, { status: 301, statusText: 'Found', headers: { location: '/bar' } }));

				const response404 = await testRequest(new Request('http://localhost/not-here'));

				expect(response404.status).toBe(301);
				expect(response404.statusText).toBe('Found');
				expect(response404.headers.get('location')).toBe('/bar');
			});

			if (environment === 'service-worker') {
				it('should pass requests to other origins on untouched', async () => {
					// a Service Worker also intercepts requests to other origins, e.g. a CDN whose paths match a fragment route
					const cdnResponse = new Response('cdn asset');
					mockShellAppResponse(cdnResponse);

					const response = await testRequest(new Request('https://cdn.example.com/foo/image.png'));

					expect(response).toBe(cdnResponse);
				});

				it('should turn a fragment redirect that it followed into a redirect on the app origin', async () => {
					// a Service Worker follows fragment redirects, and the client must still see the redirect (see reframed)
					const redirectTarget = new Response('<p>redirect target</p>', { headers: { 'content-type': 'text/html' } });
					Object.defineProperty(redirectTarget, 'redirected', { value: true });
					Object.defineProperty(redirectTarget, 'url', { value: 'http://foo.test:1234/foo/target?x=1' });
					mockFragmentFooResponse('/foo/start', redirectTarget);

					const response = await testRequest(
						new Request('http://localhost/foo/start', {
							headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' },
						}),
					);

					expect(response.status).toBe(302);
					expect(response.headers.get('location')).toBe('http://localhost/foo/target?x=1');
				});

				it('should pass an opaque redirect from the app shell on as is', async () => {
					// a Service Worker gets an opaque redirect when it fetches a redirected navigation; it can't be copied
					for (const url of ['http://localhost/', 'http://localhost/foo']) {
						const opaqueRedirect = new Response(null);
						Object.defineProperty(opaqueRedirect, 'type', { value: 'opaqueredirect' });
						mockShellAppResponse(opaqueRedirect);

						const response = await testRequest(new Request(url, { headers: { 'sec-fetch-dest': 'document' } }));

						expect(response).toBe(opaqueRedirect);
					}
				});
			}
		});

		describe(`pierced fragment requests`, () => {
			it(`should match a fragment and return html that combines the CSR-ed app shell and fragment payloads`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');

				// make one more request to the second fragment path
				mockShellAppResponse(
					new Response(`<html><body>legacy host content</body></html>`, { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentBarResponse('/bar', new Response('<p>bar fragment</p>'));

				const response2 = await testRequest(
					new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response2.status).toBe(200);
				expect(await response2.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="bar" fragment-id="test.fragment-bar" export-named-iframes="true" nested-iframe-load-timeout="30000" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>bar fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response2.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');

				// make one last request, but this time pull the fragment request from a fetcher function
				mockShellAppResponse(
					new Response(`<html><body>legacy host content</body></html>`, { headers: { 'content-type': 'text/html' } }),
				);
				const response3 = await testRequest(
					new Request('http://localhost/baz', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response3.status).toBe(200);
				expect(await response3.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="baz" fragment-id="test.fragment-baz-fetcher" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>baz fetcher response to (GET /baz)</wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response3.headers.get('x-web-fragment-id')).toBe('test.fragment-baz-fetcher');
			});

			it(`should match a fragment and return html that combines the SSR-ed app shell and fragment payloads`, async () => {
				mockShellAppResponse(
					new Response(
						'<html><body>legacy host content<web-fragment fragment-id="test.fragment-foo"></web-fragment></body></html>',
						{ headers: { 'content-type': 'text/html' } },
					),
				);
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment fragment-id="test.fragment-foo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></template></web-fragment></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
			});

			it(`should return the original app shell response but with vary header if the fragment's config disabled piercing`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/unpierced', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(`<html><body>legacy host content</body></html>`);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('<app-shell>');
			});

			it(`should strip doctype from html`, async () => {
				// browsers don't create DOM nodes for nested doctype and it could cause problems for some browsers

				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentFooResponse(
					'/foo',
					new Response('<!doctype html><html><head><title>test</title></head><body>hello</body></html>'),
				);

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><wf-html><wf-head><title>test</title></wf-head><wf-body>hello</wf-body></wf-html></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
			});

			it(`should rewrite <html>, <head>, and <body> tags in fragment's html`, async () => {
				// we want to rewrite the <html>, <head>, and <body> tags in the fragment's html because browser will otherwise strip them out

				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentFooResponse(
					'/foo',
					new Response(
						'<html lang="en-US"><head data-foo="bar"><meta>some head content</meta></head><body class="foo"><p>foo fragment</p></body></html>',
					),
				);

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><wf-html lang="en-US"><wf-head data-foo="bar"><meta>some head content</meta></wf-head><wf-body class="foo"><p>foo fragment</p></wf-body></wf-html></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
			});

			it(`should strip if-none-match and if-modified-since headers from the pierced fragment request`, async () => {
				fetchMock.doMockIf((request) => {
					if (request.url.toString() === 'http://foo.test:1234/foo') {
						expect(request.headers.has('if-none-match')).toBe(false);
						expect(request.headers.has('if-modified-since')).toBe(false);
						return true;
					}
					return false;
				}, new Response('<p>foo fragment</p>'));

				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/foo', {
						headers: {
							// must be 'document' since we are emulating piercing
							'sec-fetch-dest': 'document',
							'if-modified-since': 'Mon, 10 Mar 2025 23:55:13 GMT',
							'if-none-match': 'W/"a2fd-195827be9b2"',
						},
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
			});

			describe('an app shell with more than one bound <web-fragment> for the fragment', () => {
				const shell =
					'<html><body>shell content<web-fragment fragment-id="test.fragment-foo"></web-fragment>between<web-fragment fragment-id="test.fragment-foo"></web-fragment><web-fragment fragment-id="test.fragment-foo"></web-fragment></body></html>';
				const piercedElement = `<web-fragment fragment-id="test.fragment-foo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></template></web-fragment>`;
				const message =
					'Web Fragments: the app shell for /foo contains more than one bound <web-fragment fragment-id="test.fragment-foo">. ' +
					"A bound fragment shares the page's location, so only the first element shows it. " +
					'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
					'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once';

				async function servePage(path = '/foo', html = shell) {
					mockShellAppResponse(new Response(html, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse(path, new Response('<p>foo fragment</p>'));
					const response = await testRequest(
						new Request(`http://localhost${path}`, { headers: { 'sec-fetch-dest': 'document' } }),
					);
					expect(response.status).toBe(200);
					return response.text();
				}

				let consoleError: MockInstance<typeof console.error>;
				beforeEach(() => {
					consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
				});
				afterEach(() => {
					consoleError.mockRestore();
				});

				it(`should pierce the fragment into the first one only, and report the others`, async () => {
					const html = await servePage();

					// the error is logged once for the page, and in development each extra element shows it
					const shownMessage = message.replace(/[<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
					const duplicateElement = `<web-fragment fragment-id="test.fragment-foo"><template shadowrootmode="open"><p data-wf-duplicate style="color: #b00020; font: 14px/1.4 sans-serif;">${shownMessage}</p></template></web-fragment>`;
					expect(html).toBe(
						`<html><body>shell content${piercedElement}between${duplicateElement}${duplicateElement}</body></html>`,
					);
					expect(consoleError.mock.calls).toEqual([[message]]);
				});

				it(`should log the error once per path, not for every request`, async () => {
					await servePage();
					await servePage();
					await servePage('/foo/other');

					expect(consoleError.mock.calls).toEqual([[message], [message.replace('/foo ', '/foo/other ')]]);
				});

				it(`should stop logging the error after 100 paths`, async () => {
					for (let i = 0; i < 101; i++) await servePage(`/foo/${i}`);

					expect(consoleError).toHaveBeenCalledTimes(100);
				});

				it(`should leave the others empty in production`, async () => {
					const productionGateway = new FragmentGateway();
					productionGateway.registerFragment({
						fragmentId: 'test.fragment-foo',
						piercingClassNames: ['foo'],
						routes: { navigations: ['/foo'], assets: ['/foo'] },
						endpoint: 'http://foo.test:1234',
					});
					const middleware = getWebMiddleware(productionGateway, { mode: 'production' });
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await middleware(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
						async () => new Response(shell, { headers: { 'content-type': 'text/html' } }),
					);

					const emptyElement = '<web-fragment fragment-id="test.fragment-foo"></web-fragment>';
					expect(await response.text()).toBe(
						`<html><body>shell content${piercedElement}between${emptyElement}${emptyElement}</body></html>`,
					);
					expect(consoleError.mock.calls).toEqual([[message]]);
				});

				it(`should ignore an element in a <template>`, async () => {
					const element = '<web-fragment fragment-id="test.fragment-foo"></web-fragment>';
					// the declarative shadow root is as inert as the <template> around it
					const template = `<template>${element}<template></template><div><template shadowrootmode="open">${element}</template></div>${element}</template>`;

					const html = await servePage(
						'/foo',
						`<html><body>${template}<main>${element}</main>${template}</body></html>`,
					);

					expect(html).toBe(`<html><body>${template}<main>${piercedElement}</main>${template}</body></html>`);
					expect(consoleError).not.toHaveBeenCalled();
				});

				it(`should pierce the fragment into an element in a declarative shadow root`, async () => {
					const page = (element: string) =>
						`<html><body><app-layout><template shadowrootmode="open">${element}</template></app-layout></body></html>`;

					const html = await servePage('/foo', page('<web-fragment fragment-id="test.fragment-foo"></web-fragment>'));

					expect(html).toBe(page(piercedElement));
					expect(consoleError).not.toHaveBeenCalled();
				});
			});

			it(`should pierce the fragment into its bound <web-fragment> only, not into the unbound ones`, async () => {
				const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
				try {
					const unbound = (sku: number) =>
						`<web-fragment fragment-id="test.fragment-foo" src="/foo/card?sku=${sku}"></web-fragment>`;
					mockShellAppResponse(
						new Response(
							`<html><body>${unbound(1)}<web-fragment fragment-id="test.fragment-foo"></web-fragment>${unbound(2)}</body></html>`,
							{ headers: { 'content-type': 'text/html' } },
						),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(await response.text()).toBe(
						`<html><body>${unbound(1)}<web-fragment fragment-id="test.fragment-foo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></template></web-fragment>${unbound(2)}</body></html>`,
					);
					expect(consoleError).not.toHaveBeenCalled();
				} finally {
					consoleError.mockRestore();
				}
			});

			// https://github.com/web-fragments/web-fragments/issues/373
			describe('streaming', () => {
				const shell =
					'<html><body>shell content<web-fragment fragment-id="test.fragment-foo"></web-fragment>after the fragment</body></html>';
				const pierced = (fragmentHtml: string) =>
					`<html><body>shell content<web-fragment fragment-id="test.fragment-foo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${fragmentHtml}</wf-document><wf-end hidden></wf-end></template></web-fragment-host></template></web-fragment>after the fragment</body></html>`;

				/** A fragment body that sends its first chunk, then waits for release() before it sends the rest. */
				function gatedFragmentBody(first: string, rest: string) {
					let release!: () => void;
					const released = new Promise<void>((resolve) => (release = resolve));
					const body = new ReadableStream<Uint8Array>({
						async start(controller) {
							controller.enqueue(new TextEncoder().encode(first));
							await released;
							controller.enqueue(new TextEncoder().encode(rest));
							controller.close();
						},
					});
					return { body, release };
				}

				function withTimeout<T>(promise: Promise<T>, message: string, ms = 2000): Promise<T> {
					let timer: ReturnType<typeof setTimeout>;
					const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
					return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
				}

				/** Reads a response body chunk by chunk, keeping the text received so far. */
				function bodyReader(response: Response) {
					const reader = response.body!.getReader();
					const decoder = new TextDecoder();
					const body = {
						text: '',
						async readUntil(expected: string) {
							while (!body.text.includes(expected)) {
								const { done, value } = await withTimeout(
									reader.read(),
									`"${expected}" never arrived, received so far: ${body.text}`,
								);
								if (done) throw new Error(`the body ended before "${expected}": ${body.text}`);
								body.text += decoder.decode(value, { stream: true });
							}
						},
						async readToEnd() {
							while (true) {
								const { done, value } = await withTimeout(reader.read(), `the body never ended: ${body.text}`);
								if (done) return body.text;
								body.text += decoder.decode(value, { stream: true });
							}
						},
					};
					return body;
				}

				it(`should send the app shell and each fragment chunk as they arrive, without waiting for the whole fragment`, async () => {
					const fragment = gatedFragmentBody('<p>first chunk</p>', '<p>second chunk</p>');
					try {
						mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
						mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

						const response = await withTimeout(
							testRequest(new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } })),
							'the pierced page waited for the whole fragment before it answered',
						);
						expect(response.status).toBe(200);

						const body = bodyReader(response);
						await body.readUntil('<p>first chunk</p>');
						expect(body.text).toContain('shell content');
						expect(body.text).not.toContain('second chunk');
						expect(body.text).not.toContain('after the fragment');

						fragment.release();
						expect(await body.readToEnd()).toBe(pierced('<p>first chunk</p><p>second chunk</p>'));
					} finally {
						fragment.release();
					}
				});

				it(`should pass comments in the app shell and the fragment through as they are`, async () => {
					mockShellAppResponse(
						new Response(
							'<html><body><!--wf-fragment-forged-->shell content<web-fragment fragment-id="test.fragment-foo"></web-fragment>after the fragment</body></html>',
							{ headers: { 'content-type': 'text/html' } },
						),
					);
					mockFragmentFooResponse('/foo', new Response('<p>a</p><!--wf-fragment-forged--><p>b</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe(
						'<html><body><!--wf-fragment-forged-->' +
							pierced('<p>a</p><!--wf-fragment-forged--><p>b</p>').slice('<html><body>'.length),
					);
				});

				it(`should abort the page, rather than finish the app shell after it, when the fragment fails partway through`, async () => {
					const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
					const processErrors: unknown[] = [];
					const onProcessError = (error: unknown) => processErrors.push(error);
					process.on('unhandledRejection', onProcessError);
					process.on('uncaughtException', onProcessError);
					try {
						mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
						const body = new ReadableStream<Uint8Array>({
							async start(controller) {
								// the connection resets inside an attribute value, which would swallow the rest of the app shell
								controller.enqueue(new TextEncoder().encode('<p>partial</p><div class="ab'));
								await new Promise((resolve) => setTimeout(resolve, 50));
								controller.error(new Error('fragment connection reset'));
							},
						});
						mockFragmentFooResponse('/foo', new Response(body, { headers: { 'content-type': 'text/html' } }));

						const response = await testRequest(
							new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
						);
						expect(response.status).toBe(200);

						const reader = bodyReader(response);
						await reader.readUntil('<p>partial</p>');
						// an aborted response, not a page that hangs until the reader gives up
						await expect(reader.readToEnd()).rejects.not.toThrow(/never ended/);
						expect(reader.text).not.toContain('after the fragment');

						// let the gateway finish with the response
						await new Promise((resolve) => setTimeout(resolve, 100));
						expect(processErrors).toEqual([]);

						// the gateway says which fragment failed, once, on every runtime. On Node.js the fragment is fetched over a
						// real connection, so the gateway sees the reset as the connection's error.
						expect(consoleError.mock.calls).toEqual([
							[
								'WF Gateway: the response of fragment "test.fragment-foo" failed, aborted the page',
								isWebMiddleware
									? new Error('fragment connection reset')
									: expect.objectContaining({ message: 'terminated' }),
							],
						]);
					} finally {
						process.off('unhandledRejection', onProcessError);
						process.off('uncaughtException', onProcessError);
						consoleError.mockRestore();
					}
				});

				it(`should serve the app shell as is when it has no place for the fragment`, async () => {
					// no <web-fragment> and no </body>
					mockShellAppResponse(
						new Response('<p>shell without a body</p>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe('<p>shell without a body</p>');
				});

				/**
				 * An endless fragment body that records how much of it was read, and whether it was cancelled.
				 *
				 * @param padding the number of extra bytes in each chunk
				 */
				function endlessFragmentBody(padding = 0) {
					const state = { pulls: 0, cancelled: false };
					const body = new ReadableStream<Uint8Array>(
						{
							async pull(controller) {
								state.pulls++;
								await new Promise((resolve) => setTimeout(resolve, 5));
								controller.enqueue(new TextEncoder().encode(`<p>chunk ${state.pulls}${'.'.repeat(padding)}</p>`));
							},
							cancel() {
								state.cancelled = true;
							},
						},
						{ highWaterMark: 0 },
					);
					return { body, state };
				}

				it(`should cancel the fragment response when the app shell has no place for the fragment`, async () => {
					const fragment = endlessFragmentBody();
					mockShellAppResponse(
						new Response('<p>shell without a body</p>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(await withTimeout(response.text(), 'the page never ended')).toBe('<p>shell without a body</p>');
					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
				});

				it(`should cancel the fragment response when the app shell response has no body`, async () => {
					const fragment = endlessFragmentBody();
					mockShellAppResponse(new Response(null, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(await withTimeout(response.text(), 'the page never ended')).toBe('');
					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
				});

				it(`should cancel the fragment response when the app shell fails while it streams`, async () => {
					const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const fragment = endlessFragmentBody();
						const shellBody = new ReadableStream<Uint8Array>({
							async start(controller) {
								controller.enqueue(new TextEncoder().encode('<html><body>shell content'));
								await new Promise((resolve) => setTimeout(resolve, 50));
								controller.error(new Error('app shell connection reset'));
							},
						});
						mockShellAppResponse(new Response(shellBody, { headers: { 'content-type': 'text/html' } }));
						mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

						const response = await testRequest(
							new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
						);

						await expect(bodyReader(response).readToEnd()).rejects.not.toThrow(/never ended/);
						await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
					} finally {
						consoleError.mockRestore();
					}
				});

				it(`should cancel the app shell and the fragment responses when the client goes away`, async () => {
					const fragment = endlessFragmentBody();
					let shellCancelled = false;
					const shellBody = new ReadableStream<Uint8Array>({
						start(controller) {
							// the rest of the app shell never arrives
							controller.enqueue(new TextEncoder().encode(shell.slice(0, shell.indexOf('after the fragment'))));
						},
						cancel() {
							shellCancelled = true;
						},
					});
					mockShellAppResponse(new Response(shellBody, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					const reader = response.body!.getReader();
					let text = '';
					while (!text.includes('<p>chunk 2</p>')) {
						text += new TextDecoder().decode((await withTimeout(reader.read(), 'the fragment never arrived')).value);
					}
					await reader.cancel();

					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
					expect(shellCancelled).toBe(true);
				});

				it(`should cancel the fragment response when the client goes away after the app shell has ended`, async () => {
					const fragment = endlessFragmentBody();
					mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					const reader = response.body!.getReader();
					let text = '';
					while (!text.includes('<p>chunk 2</p>')) {
						text += new TextDecoder().decode((await withTimeout(reader.read(), 'the fragment never arrived')).value);
					}
					await reader.cancel();

					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
				});

				it(`should read the fragment response only as fast as the client reads the page`, async () => {
					// With a real server, the buffers of the sockets and of the client take in a megabyte or more before the
					// server notices that the client stalls, so the chunks are large enough to fill them quickly.
					const fragment = endlessFragmentBody(256 * 1024);
					mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse('/foo', new Response(fragment.body, { headers: { 'content-type': 'text/html' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					const reader = response.body!.getReader();
					await withTimeout(reader.read(), 'the page never started');

					// the client stalls: the gateway stops reading the fragment, which could deliver 200 chunks a second
					let pulls = -1;
					await vi.waitFor(
						async () => {
							const before = fragment.state.pulls;
							await new Promise((resolve) => setTimeout(resolve, 300));
							pulls = fragment.state.pulls;
							expect(pulls, 'the gateway keeps reading the fragment').toBe(before);
						},
						{ timeout: 5000, interval: 0 },
					);
					expect(pulls).toBeLessThan(isWebMiddleware ? 10 : 200);

					await reader.cancel();
					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
				});
			});

			describe('validators of pierced pages', () => {
				const pierced = `<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment v2</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`;
				const shellWithValidators = () =>
					new Response('<html><body>legacy host content</body></html>', {
						headers: {
							'content-type': 'text/html',
							etag: '"shell-1"',
							'last-modified': 'Mon, 10 Mar 2025 23:55:13 GMT',
						},
					});

				it(`should not send the app shell's etag or last-modified with a pierced page`, async () => {
					mockShellAppResponse(shellWithValidators());
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment v2</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe(pierced);
					expect(response.headers.get('etag')).toBeNull();
					expect(response.headers.get('last-modified')).toBeNull();
				});

				for (const etag of ['"shell-1"', 'W/"shell-1"']) {
					it(`should serve the current fragment to a conditional request for a pierced page with If-None-Match: ${etag}`, async () => {
						mockShellAppResponse(shellWithValidators());
						mockFragmentFooResponse('/foo', new Response('<p>foo fragment v2</p>'));

						const response = await testRequest(
							new Request('http://localhost/foo', {
								headers: {
									'sec-fetch-dest': 'document',
									'if-none-match': etag,
									'if-modified-since': 'Mon, 10 Mar 2025 23:55:13 GMT',
								},
							}),
						);

						expect(response.status).toBe(200);
						expect(await response.text()).toBe(pierced);
						expect(mockShellAppResponse.requestHeaders!.has('if-none-match')).toBe(false);
						expect(mockShellAppResponse.requestHeaders!.has('if-modified-since')).toBe(false);
					});
				}

				it(`should not send range headers to the app shell of a pierced page`, async () => {
					mockShellAppResponse(shellWithValidators());
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment v2</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', {
							headers: {
								'sec-fetch-dest': 'document',
								accept: 'text/html',
								range: 'bytes=0-10',
								'if-range': '"shell-1"',
							},
						}),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe(pierced);
					expect(mockShellAppResponse.requestHeaders!.has('range')).toBe(false);
					expect(mockShellAppResponse.requestHeaders!.has('if-range')).toBe(false);
					// the other request headers still reach the app shell (a Service Worker never sees sec-fetch-dest)
					expect(mockShellAppResponse.requestHeaders!.get('accept')).toBe('text/html');
				});

				it(`should keep the validators of a route that doesn't pierce, and let the app shell revalidate it`, async () => {
					mockShellAppResponse(shellWithValidators());

					const response = await testRequest(
						new Request('http://localhost/unpierced', {
							headers: { 'sec-fetch-dest': 'document', 'if-none-match': '"shell-1"' },
						}),
					);

					expect(response.status).toBe(304);
					expect(response.headers.get('etag')).toBe('"shell-1"');
				});

				if (environment === 'web') {
					it(`should warn once when the app shell answers a pierced page with a 304 because next() ignored its request`, async () => {
						const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
						const gateway = new FragmentGateway();
						gateway.registerFragment({
							fragmentId: 'test.fragment-foo',
							piercingClassNames: ['foo'],
							routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
							endpoint: 'http://foo.test:1234',
						});
						const middleware = getWebMiddleware(gateway);
						const request = () =>
							new Request('http://localhost/foo', {
								headers: { 'sec-fetch-dest': 'document', 'if-none-match': '"shell-1"' },
							});

						for (let i = 0; i < 2; i++) {
							mockFragmentFooResponse('/foo', new Response('<p>foo fragment v2</p>'));
							const originalRequest = request();
							// a next() that always sends the original request, so the app shell still sees If-None-Match
							const response = await middleware(originalRequest, async () => {
								mockShellAppResponse(shellWithValidators());
								return mockShellAppResponse.getResponse(originalRequest.headers)!;
							});
							expect(response.status).toBe(304);
						}

						expect(warn).toHaveBeenCalledTimes(1);
						expect(warn.mock.calls[0][0]).toContain('304 Not Modified');
						warn.mockRestore();
					});
				}

				it(`should keep the validators of an app shell page without fragments, and let the app shell revalidate it`, async () => {
					mockShellAppResponse(shellWithValidators());
					const response = await testRequest(
						new Request('http://localhost/', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					expect(response.status).toBe(200);
					expect(response.headers.get('etag')).toBe('"shell-1"');
					expect(response.headers.get('last-modified')).toBe('Mon, 10 Mar 2025 23:55:13 GMT');
					await response.body?.cancel();

					mockShellAppResponse(shellWithValidators());
					const revalidated = await testRequest(
						new Request('http://localhost/', {
							headers: { 'sec-fetch-dest': 'document', 'if-none-match': '"shell-1"' },
						}),
					);
					expect(revalidated.status).toBe(304);
				});
			});

			it(`should pass the fragment id that the client sent on to the fragment endpoint`, async () => {
				// <web-fragment> names its fragment in this header; a fragment endpoint on another origin must allow it in
				// CORS requests from a Service Worker gateway, so every runtime forwards it the same way
				fetchMock.doMockIf((request) => {
					if (request.url.toString() === 'http://foo.test:1234/foo') {
						expect(request.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
						return true;
					}
					return false;
				}, new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', {
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.fragment-foo' },
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('<p>foo fragment</p>');
			});

			it(`should append additional headers to the SSR request for the fragment`, async () => {
				fetchMock.doMockIf((request) => {
					if (request.url.toString() === 'http://foo.test:1234/foo') {
						expect(request.headers.get('accept-language')).toBe('sk-SK');
						expect(request.headers.get('x-color-mode')).toBe('dark');
						return true;
					}
					return false;
				}, new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'empty' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('<p>foo fragment</p>');
			});

			it(`should append x-forwarded-host and x-forwarded-proto headers to the SSR request for the fragment`, async () => {
				fetchMock.doMockIf((request) => {
					if (request.url.toString() === 'http://foo.test:1234/foo') {
						expect(request.headers.get('x-forwarded-host')).toBe(testHost());
						expect(request.headers.get('x-forwarded-proto')).toBe('http');
						return true;
					}
					return false;
				}, new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'empty' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('<p>foo fragment</p>');
			});

			it('should preserve all headers from the app shell response in the final combined response', async () => {
				mockShellAppResponse(
					new Response('<html><body>app shell</body></html>', {
						status: 200,
						// create a response with duplicate set-cookie headers
						headers: new Headers([
							['content-type', 'text/html'],
							['x-custom-header', 'goat'],
							['set-cookie', 'c1=val1; httpOnly'],
							['set-cookie', 'c2=val2'],
							['set-cookie', 'c3=val3'],
						]),
					}),
				);
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>app shell<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('set-cookie')?.replace(/\s/g, '')).toBe('c1=val1;httpOnly,c2=val2,c3=val3');
			});

			describe('forwardFragmentHeaders', () => {
				it(`should forward the listed headers of the fragment's response, not the app shell's`, async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell</body></html>', {
							headers: new Headers([
								['content-type', 'text/html'],
								['x-fragment-version', 'shell'],
								['set-cookie', 'shell=1'],
							]),
						}),
					);
					mockFragmentFooResponse(
						'/foo',
						new Response('<p>foo fragment</p>', {
							headers: new Headers([
								['content-type', 'text/html'],
								['x-fragment-version', 'foo-v2'],
								['set-cookie', 'foo1=a; HttpOnly'],
								['set-cookie', 'foo2=b'],
							]),
						}),
					);

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(response.headers.get('x-fragment-version')).toBe('shell, foo-v2');
					expect(response.headers.getSetCookie()).toEqual(['shell=1', 'foo1=a; HttpOnly', 'foo2=b']);
					expect(await response.text()).toContain('<wf-document><p>foo fragment</p></wf-document>');
				});

				it(`should not forward reserved x-web-fragment headers, not even when they are listed`, async () => {
					const spoofedHeaders = {
						'content-type': 'text/html',
						'x-fragment-version': 'bar-v2',
						'x-web-fragment': 'bar',
						'x-web-fragment-id': 'spoofed',
						'x-web-fragment-foo': 'bar',
					};
					const shellResponse = () =>
						new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } });

					mockShellAppResponse(shellResponse());
					mockFragmentBarResponse('/bar', new Response('<p>bar fragment</p>', { headers: spoofedHeaders }));
					const response = await testRequest(
						new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(await response.text()).toContain('<wf-document><p>bar fragment</p></wf-document>');
					expect(response.headers.get('x-fragment-version')).toBe('bar-v2');
					expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
					expect(response.headers.has('x-web-fragment')).toBe(false);
					expect(response.headers.has('x-web-fragment-foo')).toBe(false);

					// the same goes for an onEndpointFetchError response
					mockShellAppResponse(shellResponse());
					mockFragmentBarResponse('/bar', new Response('error', { status: 500 }));
					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('<p>bar fallback</p>', { headers: spoofedHeaders }),
					});
					const fallbackResponse = await testRequest(
						new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(await fallbackResponse.text()).toContain('<wf-document><p>bar fallback</p></wf-document>');
					expect(fallbackResponse.headers.get('x-fragment-version')).toBe('bar-v2');
					expect(fallbackResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
					expect(fallbackResponse.headers.has('x-web-fragment')).toBe(false);
					expect(fallbackResponse.headers.has('x-web-fragment-foo')).toBe(false);
				});

				it(`should not add a listed header that the fragment's response doesn't have`, async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(response.headers.has('x-fragment-version')).toBe(false);
					expect(response.headers.has('set-cookie')).toBe(false);
				});

				it(`should forward the listed headers of the onEndpointFetchError response that is pierced in the fragment's place`, async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentBarResponse(
						'/bar',
						new Response('fragment failed to render 🙈', { status: 500, headers: { 'x-fragment-version': 'bar-v1' } }),
					);
					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('<p>bar is unavailable</p>', { headers: { 'x-fragment-version': 'fallback' } }),
					});

					const response = await testRequest(
						new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(response.headers.get('x-fragment-version')).toBe('fallback');
					expect(await response.text()).toContain('<wf-document><p>bar is unavailable</p></wf-document>');
				});

				for (const [description, headers, status, shellCookies] of [
					['a pierced page', { 'sec-fetch-dest': 'document' }, 200, ['shell=1']],
					['a soft navigation', SOFT_NAV_HEADERS, 401, []],
				] as const) {
					it(`should keep the listed headers of a failed response on the default error of ${description}`, async () => {
						mockShellAppResponse(
							new Response('<html><body>app shell</body></html>', {
								headers: { 'content-type': 'text/html', 'set-cookie': 'shell=1' },
							}),
						);
						mockFragmentFooResponse(
							'/foo',
							new Response('please log in', {
								status: 401,
								headers: [
									['set-cookie', 'session=; Max-Age=0'],
									['set-cookie', 'hint=login'],
									['x-fragment-version', 'foo-v2'],
									['x-internal', 'not listed'],
								],
							}),
						);

						const response = await testRequest(new Request('http://localhost/foo', { headers }));

						expect(response.status).toBe(status);
						expect(response.headers.getSetCookie()).toEqual([...shellCookies, 'session=; Max-Age=0', 'hint=login']);
						expect(response.headers.get('x-fragment-version')).toBe('foo-v2');
						expect(response.headers.has('x-internal')).toBe(false);
						expect(await response.text()).toContain('Failed to fetch fragment!');
					});
				}

				it(`should not keep listed headers that describe the body that the default error replaces`, async () => {
					const productionGateway = new FragmentGateway();
					productionGateway.registerFragment({
						fragmentId: 'test.fragment-error',
						piercingClassNames: [],
						routes: { navigations: ['/error'], assets: ['/error'] },
						endpoint: async () =>
							new Response('{}', {
								status: 500,
								headers: {
									'content-type': 'application/json',
									'content-length': '2',
									etag: '"json"',
									'last-modified': 'Wed, 30 Dec 2026 00:00:00 GMT',
									'retry-after': '60',
								},
							}),
						forwardFragmentHeaders: ['content-type', 'content-length', 'etag', 'last-modified', 'retry-after'],
					});
					const middleware = getWebMiddleware(productionGateway, { mode: 'production' });

					const response = await middleware(
						new Request('http://localhost/error', { headers: SOFT_NAV_HEADERS }),
						async () => new Response(),
					);

					expect(response.status).toBe(500);
					expect(response.headers.get('content-type')).toBe('text/html;charset=UTF-8');
					expect(response.headers.has('content-length')).toBe(false);
					expect(response.headers.has('etag')).toBe(false);
					expect(response.headers.has('last-modified')).toBe(false);
					expect(response.headers.get('retry-after')).toBe('60');
				});
			});

			it(`should make all script tags and preload links in pierced fragment's shadow root inert`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentFooResponse(
					'/foo',
					new Response(
						'<link rel="preload" href="_fragments/foo/preload.js" as="script">' +
							'<link rel="prefetch" href="_fragments/foo/prefetch.js" as="script">' +
							'<link rel="modulepreload" href="_fragments/foo/modulepreload.js" as="script">' +
							'<script>console.log("regular inline script")</script>' +
							'<script async>console.log("async inline script")</script>' +
							'<script deferred>console.log("deferred inline script")</script>' +
							'<script type="module">console.log("regular inline module script")</script>' +
							'<script src="_fragments/foo/test.js"></script>' +
							'<script type="module" src="_fragments/foo/test.js"></script>',
					),
				);

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${
						'<link rel="inert-preload" href="_fragments/foo/preload.js" as="script">' +
						'<link rel="inert-prefetch" href="_fragments/foo/prefetch.js" as="script">' +
						'<link rel="inert-modulepreload" href="_fragments/foo/modulepreload.js" as="script">' +
						'<script type="inert">console.log("regular inline script")</script>' +
						'<script type="inert" data-script-async="">console.log("async inline script")</script>' +
						'<script deferred type="inert">console.log("deferred inline script")</script>' +
						'<script type="inert" data-script-type="module">console.log("regular inline module script")</script>' +
						'<script src="_fragments/foo/test.js" type="inert"></script>' +
						'<script type="inert" src="_fragments/foo/test.js" data-script-type="module"></script>'
					}</wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
			});

			describe("iframes in a pierced fragment's html", () => {
				async function pierce(html: string) {
					mockShellAppResponse(
						new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo', new Response(html));
					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					return (await response.text()).match(/<wf-document>(.*)<\/wf-document>/s)![1];
				}
				const script = '<script>1</script>';
				const inertScript = '<script type="inert">1</script>';

				for (const [description, html, expected] of [
					['hold back src', '<iframe src="/a?b&amp;c"></iframe>', '<iframe data-inert-src="/a?b&amp;c"></iframe>'],
					[
						'hold back srcdoc',
						'<iframe srcdoc=\'<p id="a">\'></iframe>',
						'<iframe data-inert-srcdoc="<p id=&quot;a&quot;>"></iframe>',
					],
					[
						'hold back a blank src next to srcdoc',
						'<iframe src="about:blank" srcdoc="a"></iframe>',
						'<iframe data-inert-srcdoc="a" data-inert-src="about:blank"></iframe>',
					],
					[
						'hold back an empty src next to srcdoc',
						'<iframe src="" srcdoc="a"></iframe>',
						'<iframe data-inert-srcdoc="a" data-inert-src=""></iframe>',
					],
					[
						'hold back onload',
						'<iframe src="/a" onload="b()"></iframe>',
						'<iframe data-inert-onload="b()" data-inert-src="/a"></iframe>',
					],
					['leave about:blank as it is', '<iframe src="about:blank"></iframe>', '<iframe src="about:blank"></iframe>'],
					['leave an iframe without a page as it is', '<iframe></iframe>', '<iframe></iframe>'],
					[
						'leave <template> as it is',
						'<template><iframe src="/a"></iframe></template>',
						'<template><iframe src="/a"></iframe></template>',
					],
					[
						'leave <noscript> as it is',
						'<noscript><iframe src="/a"></iframe></noscript>',
						'<noscript><iframe src="/a"></iframe></noscript>',
					],
				]) {
					it(`should ${description} below a script`, async () => {
						expect(await pierce(script + html)).toBe(inertScript + expected);
					});
				}

				for (const [description, html, isBlocking] of [
					['above the script', '', false],
					['below an external script', '<script src="/a.js"></script>', true],
					['below a script with a JavaScript type', '<script type="text/javascript">1</script>', true],
					['below an inline script with async', '<script async>1</script>', true],
					['below an async script', '<script async src="/a.js"></script>', false],
					['below a defer script', '<script defer src="/a.js"></script>', false],
					['below a module script', '<script type="module">1</script>', false],
					['below a data block', '<script type="application/json">1</script>', false],
					['below a nomodule script', '<script nomodule src="/a.js"></script>', false],
					['below a script in a <template>', '<template><script>1</script></template>', false],
				] as const) {
					it(`should ${isBlocking ? 'hold back' : 'not hold back'} an iframe ${description}`, async () => {
						const result = await pierce(`${html}<iframe src="/b"></iframe>${html ? '' : script}`);
						expect(result).toContain(isBlocking ? '<iframe data-inert-src="/b">' : '<iframe src="/b">');
					});
				}
			});

			describe('navigations with a request body', () => {
				const formPost = (path: string, method = 'POST', body = 'comment=hello&remember=on') =>
					new Request(`http://localhost${path}`, {
						method,
						headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-dest': 'document' },
						body,
					});

				for (const method of ['POST', 'PUT', 'DELETE']) {
					it(`should send a ${method} navigation to a piercing fragment's route to the app shell and pierce the fragment with a GET`, async () => {
						mockShellAppResponse(
							new Response('<html><body>legacy host content</body></html>', {
								headers: { 'content-type': 'text/html' },
							}),
						);
						mockFragmentFooResponse('/foo/comments', new Response('<p>foo fragment</p>'));

						const response = await testRequest(formPost('/foo/comments', method));

						expect(response.status).toBe(200);
						expect(await response.text()).toBe(
							`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
						);
						expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');

						// the app shell got the request body
						expect(mockShellAppResponse.requestBody).toBe('comment=hello&remember=on');

						// and the fragment endpoint got a GET without a body
						expect(fetchMock).toHaveBeenCalledTimes(1);
						const fragmentRequest = fetchMock.mock.calls[0][0] as Request;
						expect(fragmentRequest.url).toBe('http://foo.test:1234/foo/comments');
						expect(fragmentRequest.method).toBe('GET');
						expect(fragmentRequest.body).toBeNull();
						expect(fragmentRequest.headers.get('content-type')).toBeNull();
						expect(fragmentRequest.headers.get('content-length')).toBeNull();
					});
				}

				it(`should not send the headers of the request body to the fragment it pierces with a GET`, async () => {
					mockShellAppResponse(
						new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo/comments', new Response('<p>foo fragment</p>'));

					const request = formPost('/foo/comments');
					request.headers.set('content-language', 'fr');
					request.headers.set('content-location', '/foo/comments/draft');
					request.headers.set('accept-language', 'fr');

					const response = await testRequest(request);

					expect(response.status).toBe(200);
					await response.text();
					const fragmentRequest = fetchMock.mock.calls[0][0] as Request;
					const contentHeaders = [...fragmentRequest.headers.keys()].filter((name) => name.startsWith('content-'));
					expect(contentHeaders).toEqual([]);
					// other headers still reach the fragment
					expect(fragmentRequest.headers.get('accept-language')).toBe('sk-SK');
					expect(mockShellAppResponse.requestBody).toBe('comment=hello&remember=on');
				});

				it(`should give the app shell a large body of a POST navigation to a piercing fragment's route`, async () => {
					mockShellAppResponse(
						new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
					);
					mockFragmentFooResponse('/foo/upload', new Response('<p>foo fragment</p>'));
					const largeBody = 'x'.repeat(5 * 1024 * 1024);

					const response = await testRequest(formPost('/foo/upload', 'POST', largeBody));

					expect(response.status).toBe(200);
					await response.text();
					expect(mockShellAppResponse.requestBody?.length).toBe(largeBody.length);
				});

				it(`should pass the app shell's redirect after a POST navigation through to the client`, async () => {
					mockShellAppResponse(new Response(null, { status: 303, headers: { location: '/foo/comments?posted' } }));
					mockFragmentFooResponse('/foo/comments', new Response('<p>foo fragment</p>'));

					const response = await testRequest(formPost('/foo/comments'));

					expect(response.status).toBe(303);
					expect(response.headers.get('location')).toBe('/foo/comments?posted');
					expect(response.headers.get('x-web-fragment-id')).toBe('<app-shell>');
					expect(mockShellAppResponse.requestBody).toBe('comment=hello&remember=on');
				});

				it(`should send a POST navigation to the route of a fragment that doesn't pierce to the app shell only`, async () => {
					mockShellAppResponse(
						new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
					);

					const response = await testRequest(formPost('/unpierced/comments'));

					expect(response.status).toBe(200);
					expect(await response.text()).toBe('<html><body>legacy host content</body></html>');
					expect(mockShellAppResponse.requestBody).toBe('comment=hello&remember=on');
					expect(fetchMock).not.toHaveBeenCalled();
				});

				it(`should send a POST that isn't a navigation to the fragment endpoint with its body`, async () => {
					// read the body while handling the request, like a fragment server does
					let fragmentRequestBody: string | null = null;
					fetchMock.doMockIf('http://foo.test:1234/foo/comments', async (fragmentRequest) => {
						fragmentRequestBody = await fragmentRequest.text();
						return '{"ok":true}';
					});

					const response = await testRequest(
						new Request('http://localhost/foo/comments', {
							method: 'POST',
							headers: { 'content-type': 'application/json', 'sec-fetch-dest': 'empty' },
							body: '{"comment":"hello"}',
						}),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe('{"ok":true}');
					expect(fetchMock).toHaveBeenCalledTimes(1);
					const fragmentRequest = fetchMock.mock.calls[0][0] as Request;
					expect(fragmentRequest.method).toBe('POST');
					expect(fragmentRequestBody).toBe('{"comment":"hello"}');
					expect(mockShellAppResponse.requestBody).toBeNull();
				});
			});

			describe('error handling', () => {
				// TODO: should this be configurable? By default we hard fail, but if we want the fragments to be resilient against app shell failures we should allow the shell to fail and fragment to still pierce.
				it('should serve the app shell server error page without a fragment when server-side app shell error occurs', async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell error 😢</body></html>', {
							status: 500,
							headers: { 'content-type': 'text/html' },
						}),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(500);
					expect(await response.text()).toBe(`<html><body>app shell error 😢</body></html>`);
				});

				it('should serve the app shell with the default fragment SSR fetch error message when fragment endpoint errors', async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell 🙂</body></html>', {
							status: 200,
							headers: { 'content-type': 'text/html' },
						}),
					);
					mockFragmentFooResponse('/foo', new Response('fragment failed to render 🙈', { status: 500 }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(stripMultipleSpaces(await errorHtml(response))).toBe(
						stripMultipleSpaces(
							`<html><body>app shell 🙂<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>Failed to fetch fragment!<br>Fragment: test.fragment-foo<br>Endpoint: ${endpointOf('http://foo.test:1234')}<br>Request: GET http://${testHost()}/foo<br>Response: HTTP 500</p><details><summary>Response headers</summary><pre><code>content-type: text/plain;charset=UTF-8</code></pre></details><details><summary>Response body</summary><pre><code>fragment failed to render 🙈</code></pre></details></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
						),
					);
				});

				it('should serve the app shell with the default fragment SSR fetch error message when fragment endpoint returns a redirect response', async () => {
					/**
					 * We can't follow redirects when piercing because the location.href would get out of sync between the fragment's server-side and client-side.
					 *
					 * For this reason, we need to treat redirects as errors.
					 */

					mockShellAppResponse(
						new Response('<html><body>app shell 🙂</body></html>', {
							status: 200,
							headers: { 'content-type': 'text/html' },
						}),
					);
					mockFragmentFooResponse('/foo', new Response(null, { status: 302, headers: { location: '/foo/bar' } }));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(stripMultipleSpaces(await errorHtml(response))).toBe(
						stripMultipleSpaces(
							`<html><body>app shell 🙂<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>Failed to fetch fragment!<br>Fragment: test.fragment-foo<br>Endpoint: ${endpointOf('http://foo.test:1234')}<br>Request: GET http://${testHost()}/foo<br>Response: HTTP 302<br>Location: /foo/bar</p><details><summary>Response headers</summary><pre><code>location: /foo/bar</code></pre></details></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
						),
					);
				});

				it('should serve the app shell with a fragment-specific fetch error message when fragment endpoint errors', async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell 🙂</body></html>', {
							status: 200,
							headers: { 'content-type': 'text/html' },
						}),
					);
					mockFragmentBarResponse('/bar', new Response('fragment failed to render 🙈', { status: 500 }));

					customFragmentBarOnEndpointFetchError = async (req, responseOrError) => {
						return {
							response: new Response(
								`<p>custom error: Fetching Bar fragment failed!<br>url: ${req.url}<br>error: ${responseOrError instanceof Response ? await responseOrError.text() : responseOrError}</p>`,
								{
									status: 500,
									headers: { 'content-type': 'text/html' },
								},
							),
						};
					};

					const response = await testRequest(
						new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					// the overall response should be 200
					expect(response.status).toBe(200);
					// but the response should contain a custom error message from the fragment gateway
					expect(stripMultipleSpaces(await response.text())).toBe(
						stripMultipleSpaces(
							`<html><body>app shell 🙂<web-fragment-host class="bar" fragment-id="test.fragment-bar" export-named-iframes="true" nested-iframe-load-timeout="30000" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>custom error: Fetching Bar fragment failed!<br>url: http://${testHost()}/bar<br>error: fragment failed to render 🙈</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
						),
					);
				});

				it('should support serving the fragment-specific fetch error directly when fragment endpoint errors', async () => {
					mockShellAppResponse(
						new Response('<html><body>app shell 🙂</body></html>', {
							status: 200,
							headers: { 'content-type': 'text/html' },
						}),
					);

					mockFragmentBarResponse('/bar', new Response('session expired', { status: 401 }));

					customFragmentBarOnEndpointFetchError = async (req, responseOrError) => {
						if (responseOrError instanceof Response && responseOrError.status === 401) {
							return { response: Response.redirect('http://sso.test/login', 302), overrideResponse: true };
						}
						throw new Error('unexpected request');
					};

					const response = await testRequest(
						new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'document' }, redirect: 'manual' }),
					);

					expect(response.status).toBe(302);
					expect(response.headers.get('location')).toBe('http://sso.test/login');
					expect(await response.text()).toBe('');
				});

				it('should handle non-document fragment fetch errors through onEndpointFetchError', async () => {
					fetchMock.doMockIf('http://bar.test:4321/bar-static/image.jpg', () => {
						throw new Error('fragment server unavailable');
					});

					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('custom unavailable', {
							status: 503,
							headers: { 'content-type': 'text/plain' },
						}),
					});

					const response = await testRequest(
						new Request('http://localhost/bar-static/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
					);

					expect(response.status).toBe(503);
					expect(await response.text()).toBe('custom unavailable');
					expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
				});

				for (const status of [404, 500]) {
					it(`should pass a ${status} response to a soft navigation to onEndpointFetchError`, async () => {
						mockFragmentBarResponse('/bar/some/path', new Response('bar failed', { status }));
						customFragmentBarOnEndpointFetchError = async (req, responseOrError) => ({
							response: new Response(
								`<html><body>${req.headers.get('x-fragment-mode')} ${(responseOrError as Response).status} ${await (responseOrError as Response).text()}</body></html>`,
								{ headers: { 'content-type': 'text/html' } },
							),
						});

						const response = await testRequest(
							new Request('http://localhost/bar/some/path', { headers: SOFT_NAV_HEADERS }),
						);

						expect(response.status).toBe(200);
						expect(await response.text()).toBe(`<wf-html><wf-body>embedded ${status} bar failed</wf-body></wf-html>`);
						expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
					});
				}

				it('should serve the default error if onEndpointFetchError reads the response to a soft navigation and throws', async () => {
					const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
					mockFragmentBarResponse('/bar/some/path', new Response('not json', { status: 500 }));
					customFragmentBarOnEndpointFetchError = async (req, responseOrError) => {
						const { message } = await (responseOrError as Response).json();
						return { response: new Response(message) };
					};

					const response = await testRequest(
						new Request('http://localhost/bar/some/path', { headers: SOFT_NAV_HEADERS }),
					);

					consoleError.mockRestore();

					expect(response.status).toBe(500);
					expect(await response.text()).toContain('Response: HTTP 500');
				});

				it('should not wait for the body of an error response in production, where the default error does not show it', async () => {
					const productionGateway = new FragmentGateway();
					productionGateway.registerFragment({
						fragmentId: 'test.fragment-slow-error',
						piercingClassNames: [],
						routes: { navigations: ['/slow-error'], assets: ['/slow-error'] },
						// the body of this response never ends
						endpoint: async () => new Response(new ReadableStream(), { status: 500 }),
					});
					const middleware = getWebMiddleware(productionGateway, { mode: 'production' });

					const response = await middleware(
						new Request('http://localhost/slow-error', { headers: { 'sec-fetch-dest': 'document' } }),
						async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toContain(
						"<p>Sorry, something went wrong, and this content can't be shown right now.</p>",
					);
				});

				it('should show the same default error on a pierced page and on a soft navigation', async () => {
					const respond = () => {
						mockShellAppResponse(
							new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }),
						);
						mockFragmentFooResponse(
							'/foo/missing?a=1&b=2',
							new Response('<b>no such foo</b>', {
								status: 404,
								headers: [
									['x-foo', '<1>'],
									['set-cookie', 'sid=secret; HttpOnly'],
								],
							}),
						);
					};

					respond();
					const softNavigation = await testRequest(
						new Request('http://localhost/foo/missing?a=1&b=2', { headers: SOFT_NAV_HEADERS }),
					);
					expect(softNavigation.status).toBe(404);
					const html = await errorHtml(softNavigation);
					expect(html).toMatch(
						/^<p>Failed to fetch fragment!<br>Fragment: test\.fragment-foo<br>.*a=1&#38;b=2<br>Response: HTTP 404.*<\/p><details><summary>Response headers<\/summary><pre><code>content-type: text\/plain;charset=UTF-8\nset-cookie: sid=…; HttpOnly\nx-foo: &#60;1&#62;<\/code><\/pre><\/details><details><summary>Response body<\/summary><pre><code>&#60;b&#62;no such foo&#60;\/b&#62;<\/code><\/pre><\/details>$/,
					);

					respond();
					const piercedPage = await testRequest(
						new Request('http://localhost/foo/missing?a=1&b=2', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					expect(piercedPage.status).toBe(200);
					expect(await errorHtml(piercedPage)).toContain(`<wf-document>${html}</wf-document>`);
				});

				for (const [description, endpoint] of [
					['an error response', async () => new Response('secret details', { status: 503 })],
					['a failed fetch', () => Promise.reject(new Error('secret details'))],
				] as const) {
					it(`should show the same generic error for ${description} in production, without internals`, async () => {
						const productionGateway = new FragmentGateway();
						productionGateway.registerFragment({
							fragmentId: 'test.fragment-secret',
							piercingClassNames: [],
							routes: { navigations: ['/secret'], assets: ['/secret'] },
							endpoint,
						});
						const middleware = getWebMiddleware(productionGateway, { mode: 'production' });
						const load = async (headers: Record<string, string>) => {
							const response = await middleware(
								new Request('http://localhost/secret', { headers }),
								async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
							);
							return response.text();
						};

						const error = "<p>Sorry, something went wrong, and this content can't be shown right now.</p>";
						expect(await load(SOFT_NAV_HEADERS)).toBe(error);
						const piercedPage = await load({ 'sec-fetch-dest': 'document' });
						expect(piercedPage).toContain(`<wf-document>${error}</wf-document>`);
						expect(piercedPage).not.toContain('secret details');
					});
				}

				for (const [description, status, headers] of [
					['a 304 response to a soft navigation', 304, SOFT_NAV_HEADERS],
					['an error response to a data request', 500, { 'sec-fetch-dest': 'empty' }],
					['an error response to an asset request', 404, { 'sec-fetch-dest': 'image' }],
				] as const) {
					it(`should not pass ${description} to onEndpointFetchError`, async () => {
						const body = status === 304 ? null : 'from bar';
						mockFragmentBarResponse('/bar/some/path', new Response(body, { status }));
						customFragmentBarOnEndpointFetchError = async () => ({ response: new Response('fallback') });

						const response = await testRequest(new Request('http://localhost/bar/some/path', { headers }));

						expect(response.status).toBe(status);
						expect(await response.text()).toBe(body ?? '');
					});
				}

				it('should serve an overriding onEndpointFetchError response for non-document fragment fetch errors', async () => {
					fetchMock.doMockIf('http://bar.test:4321/bar-static/image.jpg', () => {
						throw new Error('fragment server unavailable');
					});
					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('override unavailable', { status: 503 }),
						overrideResponse: true,
					});
					const response = await testRequest(
						new Request('http://localhost/bar-static/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
					);
					expect(response.status).toBe(503);
					expect(await response.text()).toBe('override unavailable');
				});

				for (const [description, appShellResponse] of [
					[
						'an error',
						() => new Response('<p>app shell error</p>', { status: 500, headers: { 'content-type': 'text/html' } }),
					],
					['a redirect', () => new Response(null, { status: 303, headers: { location: '/somewhere' } })],
					['not html', () => new Response('{}', { headers: { 'content-type': 'application/json' } })],
				] as const) {
					it(`should not leave a failed fragment fetch unhandled when the app shell response is ${description}`, async () => {
						const unhandledRejections: unknown[] = [];
						const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
						process.on('unhandledRejection', onUnhandledRejection);

						try {
							mockShellAppResponse(appShellResponse());
							fetchMock.doMockIf('http://foo.test:1234/foo', () => {
								throw new Error('fragment server unavailable');
							});

							const response = await testRequest(
								new Request('http://localhost/foo', {
									headers: { 'sec-fetch-dest': 'document' },
									redirect: 'manual',
								}),
							);
							const expected = appShellResponse();

							expect(response.status).toBe(expected.status);
							expect(await response.text()).toBe(await expected.text());

							// give a rejection that nobody handles the time to be reported
							await new Promise((resolve) => setTimeout(resolve, 50));
							expect(unhandledRejections).toEqual([]);
						} finally {
							process.off('unhandledRejection', onUnhandledRejection);
						}
					});
				}

				// the web and service-worker environments call the middleware directly, the others go through an HTTP server
				if (isWebMiddleware) {
					it('should not leave a failed fragment fetch unhandled when the app shell fails', async () => {
						const unhandledRejections: unknown[] = [];
						const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason);
						process.on('unhandledRejection', onUnhandledRejection);

						try {
							fetchMock.doMockIf('http://foo.test:1234/foo', () => {
								throw new Error('fragment server unavailable');
							});
							const gateway = new FragmentGateway();
							gateway.registerFragment({
								fragmentId: 'test.fragment-foo',
								routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
								endpoint: 'http://foo.test:1234',
							});
							const webMiddleware = getWebMiddleware(gateway);

							await expect(
								webMiddleware(new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }), () =>
									Promise.reject(new Error('app shell unavailable')),
								),
							).rejects.toThrow('app shell unavailable');

							// give a rejection that nobody handles the time to be reported
							await new Promise((resolve) => setTimeout(resolve, 50));
							expect(unhandledRejections).toEqual([]);
						} finally {
							process.off('unhandledRejection', onUnhandledRejection);
						}
					});
				} else {
					it('should not crash when the client disconnects before the response is ready', async () => {
						const errors: unknown[] = [];
						const onError = (error: unknown) => errors.push(error);
						process.on('unhandledRejection', onError);
						process.on('uncaughtException', onError);

						try {
							mockShellAppResponse(
								new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } }),
							);
							let fragmentRequested: () => void;
							const fragmentRequestedPromise = new Promise<void>((resolve) => (fragmentRequested = resolve));
							fetchMock.doMockIf('http://foo.test:1234/foo', async () => {
								fragmentRequested();
								await new Promise((resolve) => setTimeout(resolve, 100));
								return '<p>slow fragment</p>';
							});

							const abortController = new AbortController();
							const responsePromise = testRequest(
								new Request('http://localhost/foo', {
									headers: { 'sec-fetch-dest': 'document' },
									signal: abortController.signal,
								}),
							);
							await fragmentRequestedPromise;
							abortController.abort();
							await expect(responsePromise).rejects.toThrow();

							// let the gateway finish the response after the client is gone
							await new Promise((resolve) => setTimeout(resolve, 200));
							expect(errors).toEqual([]);
						} finally {
							process.off('unhandledRejection', onError);
							process.off('uncaughtException', onError);
						}
					});
				}
			});

			describe(`web fragment styles`, () => {
				it(`should inject default WF styles into the pierced response`, async () => {
					mockShellAppResponse(
						new Response(
							'<html><head><style>.appStyle { color: red }</style></head><body>legacy host content</body></html>',
							{
								headers: { 'content-type': 'text/html' },
							},
						),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toBe(
						`<html><head><style data-wf-pierced="test.fragment-foo">${WF_HOST_STYLES}</style><style>.appStyle { color: red }</style></head><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
					);
				});
			});
		});

		describe(`fragment iframe requests`, () => {
			it(`should serve a blank html document to reframed's own iframe`, async () => {
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(Object.fromEntries(response.headers.entries())).toMatchObject({
					'content-type': 'text/html;charset=UTF-8',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'test.fragment-foo',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
				});

				// make one more request to the second fragment path
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentBarResponse('/bar', new Response('<p>bar fragment</p>'));

				const response2 = await testRequest(
					new Request('http://localhost/bar?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response2.status).toBe(200);
				expect(await response2.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(Object.fromEntries(response2.headers.entries())).toMatchObject({
					'content-type': 'text/html;charset=UTF-8',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'test.fragment-bar',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
				});
			});

			it(`should serve the stub to reframed's iframe when the route pattern includes a query`, async () => {
				const response = await testRequest(
					new Request('http://localhost/search-page?fragment=search&__wf=reframed', {
						headers: { 'sec-fetch-dest': 'iframe' },
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-search');
			});

			it(`should proxy an iframe of the fragment to the fragment endpoint`, async () => {
				mockFragmentFooResponse(
					'/foo/embedded-page?a=1',
					new Response('<!doctype html><title>embedded page</title><p>embedded foo page</p>', {
						headers: { 'content-type': 'text/html' },
					}),
				);

				const response = await testRequest(
					new Request('http://localhost/foo/embedded-page?a=1', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('<!doctype html><title>embedded page</title><p>embedded foo page</p>');
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
			});

			it(`should not serve the stub to a request that only carries the marker without being an iframe request`, async () => {
				mockFragmentFooResponse('/foo?__wf=reframed', new Response('foo data'));

				const response = await testRequest(
					new Request('http://localhost/foo?__wf=reframed', { headers: { 'sec-fetch-dest': 'empty' } }),
				);

				expect(await response.text()).toBe('foo data');
			});

			it('should support adding additional response headers to the iframe response', async () => {
				mockFragmentFooResponse('/baz', new Response('<p>baz fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/baz?__wf=reframed', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					// the fragment config has a content security policy, which reframed needs to know about
					`<!doctype html><title>Web Fragments: reframed</title><meta name="web-fragments:csp">`,
				);
				expect(Object.fromEntries(response.headers.entries())).toMatchObject({
					// over-written by the fragment config
					'content-type': 'application/xhtml+xml',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'test.fragment-baz-fetcher',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
					// added by the fragment config
					'custom-header-1': 'value-1',
					'custom-header-2': 'value-2',
					'content-security-policy': "'default-src 'self'; img-src 'self' example.com'",
				});
			});
		});

		describe(`fragment soft navigation html requests`, () => {
			it(`should tell the browser the fragment's config for nested iframes in a soft navigation response`, async () => {
				mockFragmentBarResponse(
					'/bar/some/path',
					new Response('<p>bar</p>', { headers: { 'content-type': 'text/html' } }),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/bar/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(softNavResponse.headers.get('x-web-fragment-export-named-iframes')).toBe('true');
				expect(softNavResponse.headers.get('x-web-fragment-nested-iframe-load-timeout')).toBe('30000');
			});

			it(`should drop the reserved x-web-fragment headers of a fragment's soft navigation response`, async () => {
				mockFragmentFooResponse(
					'/foo/some/path',
					new Response('<p>foo</p>', {
						headers: {
							'content-type': 'text/html',
							'custom-header': 'my value',
							'x-web-fragmentation': 'unrelated',
							'X-Web-Fragment': 'bar',
							'X-Web-Fragment-Id': 'spoofed',
							'x-web-fragment-foo': 'bar',
							// fragment-foo doesn't set exportNamedIframes, and can't opt in with its own header
							'x-web-fragment-export-named-iframes': 'true',
							'x-web-fragment-nested-iframe-load-timeout': '1',
						},
					}),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(await softNavResponse.text()).toBe('<p>foo</p>');
				expect(softNavResponse.headers.get('custom-header')).toBe('my value');
				expect(softNavResponse.headers.get('x-web-fragmentation')).toBe('unrelated');
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
				expect(softNavResponse.headers.has('x-web-fragment')).toBe(false);
				expect(softNavResponse.headers.has('x-web-fragment-foo')).toBe(false);
				expect(softNavResponse.headers.has('x-web-fragment-export-named-iframes')).toBe(false);
				expect(softNavResponse.headers.has('x-web-fragment-nested-iframe-load-timeout')).toBe(false);
			});

			it(`should serve a fragment soft navigation request`, async () => {
				mockFragmentFooResponse(
					'/foo/some/path',
					new Response('<p>hello foo world!</p>', {
						headers: { 'content-type': 'text/html', 'cache-control': 'max-age=333', 'custom-header': 'my value' },
					}),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(await softNavResponse.text()).toBe(`<p>hello foo world!</p>`);
				expect(softNavResponse.headers.get('content-type')).toBe('text/html');
				expect(softNavResponse.headers.get('vary')).toBe(
					REWRITTEN_VARY + 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
				);
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
				// fragment-foo doesn't set exportNamedIframes
				expect(softNavResponse.headers.has('x-web-fragment-export-named-iframes')).toBe(false);
				// pass through all custom headers
				expect(softNavResponse.headers.get('cache-control')).toBe('max-age=333');
				expect(softNavResponse.headers.get('custom-header')).toBe('my value');

				// let's make one more request to the same path but this time with sec-fetch-dest=document to simulate hard navigation
				mockFragmentFooResponse(
					'/foo/some/path',
					new Response('<p>hello foo world!</p>', { headers: { 'content-type': 'text/html' } }),
				);
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const hardNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(hardNavResponse.status).toBe(200);
				expect(await hardNavResponse.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>hello foo world!</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(hardNavResponse.headers.get('content-type')).toBe('text/html');
				expect(hardNavResponse.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
				expect(hardNavResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
			});

			it(`should serve a redirect response as is for a fragment soft navigation request`, async () => {
				/**
				 * The client should receive a 302 without it being obscured by automatic follow on the server side.
				 *
				 * TODO: client should gracefully handle these redirects https://github.com/web-fragments/web-fragments/issues/245
				 */

				mockFragmentFooResponse(
					'/foo/some/path',
					new Response(null, {
						status: 302,
						headers: { location: '/foo/some/other/path' },
					}),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(302);
				expect(await softNavResponse.text()).toBe('');
				expect(softNavResponse.headers.get('location')).toBe('/foo/some/other/path');
				expect(softNavResponse.headers.get('content-type')).toBeNull();
				expect(softNavResponse.headers.get('vary')).toBe(
					REWRITTEN_VARY + 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
				);
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
			});

			it(`should disambiguate and serve a fragment soft navigation request`, async () => {
				// vitest-fetch-mock does not support mocking out multiple backends,
				// so this is a very clumsy workaround.
				fetchMock.doMockIf(
					() => true,
					(request) => {
						switch (request.url.toString()) {
							case 'http://dupe-a.test:1234/dupe/':
								return new Response('<p>Dupe A!</p>', { headers: { 'content-type': 'text/html' } });
							case 'http://dupe-b.test:1234/dupe/':
								return new Response('<p>Dupe B!</p>', { headers: { 'content-type': 'text/html' } });
							default:
								throw new Error(`Unexpected request to ${request.url}`);
						}
					},
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: SOFT_NAV_HEADERS,
					}),
				);

				// if ambiguous default to the first registered fragment
				expect(await softNavResponse.text()).toBe(`<p>Dupe A!</p>`);
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('test.dupe-fragment-a');

				// if requested return dupeB
				const softNavResponseB = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: { ...SOFT_NAV_HEADERS, 'x-web-fragment-id': 'test.dupe-fragment-b' },
					}),
				);

				expect(await softNavResponseB.text()).toBe(`<p>Dupe B!</p>`);
				expect(softNavResponseB.headers.get('x-web-fragment-id')).toBe('test.dupe-fragment-b');
				expect(softNavResponseB.headers.get('vary')).toBe(
					REWRITTEN_VARY + 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
				);

				// if requested return dupeA
				const softNavResponseA = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: { ...SOFT_NAV_HEADERS, 'x-web-fragment-id': 'test.dupe-fragment-a' },
					}),
				);

				expect(await softNavResponseA.text()).toBe(`<p>Dupe A!</p>`);
				expect(softNavResponseA.headers.get('x-web-fragment-id')).toBe('test.dupe-fragment-a');
			});

			it(`should rewrite any <html>, <head>, or <body> tags in the served a fragment soft navigation response`, async () => {
				mockFragmentFooResponse(
					'/foo/some/path',
					new Response(
						'<html lang="en-US"><head data-foo="bar"><meta>some head content</meta></head><body class="foo"><p>hello foo world!</p></body></html>',
						{ headers: { 'content-type': 'text/html' } },
					),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(await softNavResponse.text()).toBe(
					'<wf-html lang="en-US"><wf-head data-foo="bar"><meta>some head content</meta></wf-head><wf-body class="foo"><p>hello foo world!</p></wf-body></wf-html>',
				);
				expect(softNavResponse.headers.get('content-type')).toBe('text/html');
				expect(softNavResponse.headers.get('vary')).toBe(
					REWRITTEN_VARY + 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
				);

				// let's make one more request to the same path but this time with sec-fetch-dest=document to simulate hard navigation
				mockFragmentFooResponse(
					'/foo/some/path',
					new Response('<p>hello foo world!</p>', { headers: { 'content-type': 'text/html' } }),
				);
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const hardNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(hardNavResponse.status).toBe(200);
				expect(await hardNavResponse.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="test.fragment-foo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>hello foo world!</p></wf-document><wf-end hidden></wf-end></template></web-fragment-host></body></html>`,
				);
				expect(hardNavResponse.headers.get('content-type')).toBe('text/html');
				expect(hardNavResponse.headers.get('vary')).toBe(REWRITTEN_VARY + 'sec-fetch-dest');
			});

			it(`should append x-forwarded-host and x-forwarded-proto headers to the SSR request`, async () => {
				fetchMock.doMockIf(
					(request) => {
						if (request.url.toString() === 'http://foo.test:1234/foo/some/path') {
							expect(request.headers.get('x-forwarded-host')).toBe(testHost());
							expect(request.headers.get('x-forwarded-proto')).toBe('http');
							return true;
						}
						return false;
					},
					new Response('<p>hello foo world!</p>', { headers: { 'content-type': 'text/html' } }),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
			});

			it(`should not make script tags in the response inert - reframed makes them inert on the client-side`, async () => {
				mockFragmentFooResponse(
					'/foo',
					new Response(
						'<script>console.log("regular inline script")</script>' +
							'<script async>console.log("async inline script")</script>' +
							'<script deferred>console.log("deferred inline script")</script>' +
							'<script type="module">console.log("regular inline module script")</script>' +
							'<script src="_fragments/foo/test.js"></script>' +
							'<script type="module" src="_fragments/foo/test.js"></script>',
					),
				);

				const response = await testRequest(new Request('http://localhost/foo', { headers: SOFT_NAV_HEADERS }));

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					'<script>console.log("regular inline script")</script>' +
						'<script async>console.log("async inline script")</script>' +
						'<script deferred>console.log("deferred inline script")</script>' +
						'<script type="module">console.log("regular inline module script")</script>' +
						'<script src="_fragments/foo/test.js"></script>' +
						'<script type="module" src="_fragments/foo/test.js"></script>',
				);
			});
		});

		// https://github.com/web-fragments/web-fragments/issues/322
		// https://github.com/web-fragments/web-fragments/issues/405
		describe(`fragment data requests`, () => {
			// what the browser sends for a fragment's own fetch() or XMLHttpRequest
			const DATA_HEADERS = { 'sec-fetch-dest': 'empty' };
			const HTML_IN_JSON = JSON.stringify({ html: '<html><head></head><body>x</body></html>' });

			it(`should pass a JSON response that contains html through unchanged`, async () => {
				mockFragmentFooResponse(
					'/foo/api/data',
					new Response(HTML_IN_JSON, {
						headers: { 'content-type': 'application/json', 'custom-header': 'my value' },
					}),
				);

				const response = await testRequest(new Request('http://localhost/foo/api/data', { headers: DATA_HEADERS }));

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(HTML_IN_JSON);
				expect(response.headers.get('content-type')).toBe('application/json');
				expect(response.headers.get('custom-header')).toBe('my value');
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
			});

			it(`should pass an html response through unchanged`, async () => {
				const html = '<!doctype html><html lang="en"><head><title>t</title></head><body><p>hi</p></body></html>';
				mockFragmentBarResponse('/bar/some/path', new Response(html, { headers: { 'content-type': 'text/html' } }));

				const response = await testRequest(new Request('http://localhost/bar/some/path', { headers: DATA_HEADERS }));

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(html);
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
				// only soft navigations tell the browser the fragment's exportNamedIframes config
				expect(response.headers.has('x-web-fragment-export-named-iframes')).toBe(false);
			});

			it(`should serve a data request and a soft navigation to the same url differently, and vary on X-Fragment-Mode`, async () => {
				const html = '<html><head></head><body><p>page</p></body></html>';
				mockFragmentFooResponse('/foo/some/path', new Response(html, { headers: { 'content-type': 'text/html' } }));
				const dataResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: DATA_HEADERS }),
				);

				mockFragmentFooResponse('/foo/some/path', new Response(html, { headers: { 'content-type': 'text/html' } }));
				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(await dataResponse.text()).toBe(html);
				expect(await softNavResponse.text()).toBe(
					'<wf-html><wf-head></wf-head><wf-body><p>page</p></wf-body></wf-html>',
				);
				expect(dataResponse.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
				expect(softNavResponse.headers.get('vary')).toBe(
					REWRITTEN_VARY + 'sec-fetch-dest, x-fragment-mode, x-web-fragment-id',
				);
			});

			it(`should stream a Server-Sent Events response through unchanged`, async () => {
				const encoder = new TextEncoder();
				const firstEvent = 'data: <html><body>one</body></html>\n\n';
				const secondEvent = 'data: <html><body>two</body></html>\n\n';
				let sendSecondEvent!: () => void;
				const secondEventSent = new Promise<void>((resolve) => (sendSecondEvent = resolve));

				configurableFetcherResponse = () =>
					new Response(
						new ReadableStream({
							async start(controller) {
								controller.enqueue(encoder.encode(firstEvent));
								await secondEventSent;
								controller.enqueue(encoder.encode(secondEvent));
								controller.close();
							},
						}),
						{ headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } },
					);

				const response = await testRequest(
					new Request('http://localhost/__wf/test.fragment-configurable-fetcher/events', {
						headers: { ...DATA_HEADERS, accept: 'text/event-stream' },
					}),
				);

				expect(response.status).toBe(200);
				expect(response.headers.get('content-type')).toBe('text/event-stream');
				const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();

				// the first event arrives while the fragment still holds back the second one
				let received = '';
				while (received.length < firstEvent.length) received += (await reader.read()).value;
				expect(received).toBe(firstEvent);

				sendSecondEvent();
				for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) received += chunk.value;
				expect(received).toBe(firstEvent + secondEvent);
			});

			it(`should preserve streamed bodies of non-GET data requests`, async () => {
				fetchMock.doMockIf(
					(request) => {
						if (request.url.toString() === 'http://foo.test:1234/foo/some/path') {
							expect(request.method).toBe('PATCH');
							return true;
						}
						return false;
					},
					async (request) => {
						expect(await request.text()).toBe('{"hello":"world"}');
						return new Response('patched', { headers: { 'content-type': 'text/plain' } });
					},
				);

				const response = await testRequest(
					new Request('http://localhost/foo/some/path', {
						method: 'PATCH',
						headers: { 'content-type': 'application/json', 'sec-fetch-dest': 'empty' },
						body: '{"hello":"world"}',
						duplex: 'half',
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe('patched');
			});
		});

		describe(`request routing`, () => {
			afterEach(() => {
				vi.restoreAllMocks();
			});

			it(`should match a route pattern with search params`, async () => {
				fetchMock.doMockIf(
					'http://search.test:1234/search-page?fragment=search',
					new Response('search fragment asset', { headers: { 'content-type': 'text/plain' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/search-page?fragment=search', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(await response.text()).toBe('search fragment asset');
				expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-search');
			});

			it(`should serve a data request from the fragment named in its X-Web-Fragment-Id header`, async () => {
				fetchMock.doMockIf(
					() => true,
					(request) => {
						switch (request.url.toString()) {
							case 'http://dupe-a.test:1234/dupe/':
								return new Response('{"from":"A"}', { headers: { 'content-type': 'application/json' } });
							case 'http://dupe-b.test:1234/dupe/':
								return new Response('{"from":"B"}', { headers: { 'content-type': 'application/json' } });
							default:
								throw new Error(`Unexpected request to ${request.url}`);
						}
					},
				);

				const response = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.dupe-fragment-b' },
					}),
				);

				expect(await response.json()).toEqual({ from: 'B' });
				expect(response.headers.get('x-web-fragment-id')).toBe('test.dupe-fragment-b');
				// a request for the same url that names another fragment mustn't get this response from the HTTP cache
				expect(response.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
			});

			it(`should answer a call that names an unregistered fragment with a 404, whatever its path`, async () => {
				// for example a second <web-fragment> of a registered fragment, under an id that isn't registered. No fragment
				// of this gateway uses routePatterns, see test/gateway/routes.spec.ts for one that does
				for (const url of ['http://localhost/dupe/', 'http://localhost/search-page?fragment=search']) {
					const response = await testRequest(
						new Request(url, {
							headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.fragment-search-2' },
						}),
					);
					expect(response.status).toBe(404);
					expect(await response.text()).toBe(
						'No fragment is registered with the id "test.fragment-search-2", which the X-Web-Fragment-Id header of' +
							' this request names. Register a fragment for every `fragment-id` that is used in a page.',
					);
				}
			});
		});

		describe(`fragment asset requests`, () => {
			it(`should add Sec-Fetch-Dest to the Vary header of the fragment endpoint, for every kind of asset request`, async () => {
				for (const destination of ['image', 'script', 'style', 'font']) {
					mockFragmentFooResponse(
						'/__wf/test.fragment-foo/asset',
						new Response('asset', { headers: { 'cache-control': 'public, max-age=3600', vary: 'Accept-Language' } }),
					);

					const response = await testRequest(
						new Request('http://localhost/__wf/test.fragment-foo/asset', {
							headers: { 'sec-fetch-dest': destination },
						}),
					);

					expect(await response.text()).toBe('asset');
					expect(response.headers.get('vary')).toBe('Accept-Language, sec-fetch-dest');
					expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
				}
			});

			it(`should serve a fragment asset`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse(
					'/__wf/test.fragment-foo/image.jpg',
					new Response('lol cat img', {
						headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=333', 'custom-header': 'my value' },
					}),
				);

				const imgResponse = await testRequest(
					new Request('http://localhost/__wf/test.fragment-foo/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
				);

				expect(imgResponse.status).toBe(200);
				expect(await imgResponse.text()).toBe(`lol cat img`);
				expect(imgResponse.headers.get('content-type')).toBe('image/jpeg');
				// pass through all custom headers
				expect(imgResponse.headers.get('cache-control')).toBe('max-age=333');

				expect(imgResponse.headers.get('custom-header')).toBe('my value');
				// a navigation to the same url gets the app shell instead, so caches must tell them apart
				expect(imgResponse.headers.get('vary')).toBe('sec-fetch-dest');

				// fetch a js file from the fooFragment
				mockFragmentFooResponse(
					'/__wf/test.fragment-foo/jquery.js',
					new Response('globalThis.$ = () => {};', { headers: { 'content-type': 'text/javascript' } }),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/__wf/test.fragment-foo/jquery.js', {
						// let's also set the sec-fetch-dest as the browser would
						headers: { 'sec-fetch-dest': 'script' },
					}),
				);
				expect(jsResponse.status).toBe(200);
				expect(await jsResponse.text()).toBe(`globalThis.$ = () => {};`);
				expect(jsResponse.headers.get('content-type')).toBe('text/javascript');
				expect(jsResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-foo');

				// fetch a barFragment path
				mockFragmentBarResponse(
					'/bar-static/image.jpg',
					new Response('bar cat img', {
						headers: { 'content-type': 'image/jpeg', 'x-web-fragment-id': 'spoofed', 'x-web-fragment-foo': 'bar' },
					}),
				);

				const barImgResponse = await testRequest(
					new Request('http://localhost/bar-static/image.jpg', {
						// let's also set the sec-fetch-dest as the browser would
						headers: { 'sec-fetch-dest': 'image' },
					}),
				);

				expect(barImgResponse.status).toBe(200);
				expect(await barImgResponse.text()).toBe(`bar cat img`);
				expect(barImgResponse.headers.get('content-type')).toBe('image/jpeg');
				// the gateway drops the fragment's own reserved x-web-fragment headers
				expect(barImgResponse.headers.get('x-web-fragment-id')).toBe('test.fragment-bar');
				expect(barImgResponse.headers.has('x-web-fragment-foo')).toBe(false);
			});

			it(`should serve unmodified redirect responses`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse(
					'/__wf/test.fragment-foo/image.jpg',
					new Response(null, {
						status: 302,
						headers: {
							Location: '/__wf/test.fragment-foo/image2.jpg',
						},
					}),
				);

				const imgResponse = await testRequest(new Request('http://localhost/__wf/test.fragment-foo/image.jpg'));

				expect(imgResponse.status).toBe(302);
				expect(imgResponse.headers.get('location')).toBe('/__wf/test.fragment-foo/image2.jpg');
				// node.js always returns a body equal to an empty string rather than null, is this a bug in the adapter?
				expect(imgResponse.body === null || (await imgResponse.text()) === '').toBe(true);
			});

			it(`should handle 304 responses`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse('/__wf/test.fragment-foo/image.jpg', new Response(null, { status: 304 }));

				const imgResponse = await testRequest(
					new Request('http://localhost/__wf/test.fragment-foo/image.jpg', {
						headers: {
							'if-modified-since': 'Mon, 10 Mar 2025 23:55:13 GMT',
							'if-none-match': 'W/"a2fd-195827be9b2"',
						},
					}),
				);

				expect(imgResponse.status).toBe(304);
				expect(imgResponse.body).toBeNull();
			});

			it(`should append x-forwarded-host and x-forwarded-proto headers to the asset request`, async () => {
				fetchMock.doMockIf(
					(request) => {
						if (request.url.toString() === 'http://foo.test:1234/__wf/test.fragment-foo/image.jpg') {
							expect(request.headers.get('x-forwarded-host')).toBe(testHost());
							expect(request.headers.get('x-forwarded-proto')).toBe('http');
							return true;
						}
						return false;
					},
					new Response('lol cat img', { headers: { 'content-type': 'image/jpeg' } }),
				);

				const imgResponse = await testRequest(new Request('http://localhost/__wf/test.fragment-foo/image.jpg'));

				expect(imgResponse.status).toBe(200);
			});

			// fetch() decodes compressed bodies but keeps the encoded payload's headers
			// https://github.com/web-fragments/web-fragments/issues/293
			it(`should keep content-length when the asset response is explicitly identity-encoded`, async () => {
				mockFragmentFooResponse(
					'/__wf/test.fragment-foo/identity.js',
					new Response('globalThis.identity = true;', {
						headers: { 'content-type': 'text/javascript', 'content-encoding': 'identity', 'content-length': '27' },
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/__wf/test.fragment-foo/identity.js', {
						headers: { 'sec-fetch-dest': 'script' },
					}),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-length')).toBe('27');
				expect(await jsResponse.text()).toBe('globalThis.identity = true;');
			});

			// data requests pass through like assets (see #405)
			it(`should pass through asset responses without a content-encoding unchanged`, async () => {
				mockFragmentFooResponse(
					'/__wf/test.fragment-foo/plain.js',
					new Response('globalThis.plain = true;', {
						headers: { 'content-type': 'text/javascript', 'content-length': '24' },
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/__wf/test.fragment-foo/plain.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-length')).toBe('24');
				expect(await jsResponse.text()).toBe('globalThis.plain = true;');
			});
		});

		describe(`endpoint functions`, () => {
			const APP_ORIGIN = 'http://app.test:1234';
			const URL_IN_APP = `${APP_ORIGIN}/endpoint-function/page?x=1&y=%20`;
			/** The origin that the functions return: the mocked one, or the server that stands in for it. */
			const appOrigin = () => endpointOf(APP_ORIGIN);

			/** Mocks the server that a string or a Request sends the request to, and returns the requests it got. */
			function mockApp(
				respond: (request: Request) => Response | Promise<Response> = () => new Response('from the app'),
			) {
				const requests: Request[] = [];
				fetchMock.doMockIf(
					(request) => request.url.startsWith(APP_ORIGIN),
					(request) => {
						requests.push(request);
						return respond(request);
					},
				);
				return requests;
			}

			/** Sends a request to the fragment whose endpoint is `endpointFunction`. */
			function requestFragment(init: RequestInit = {}) {
				return testRequest(
					new Request('http://localhost/endpoint-function/page?x=1&y=%20', {
						...init,
						headers: { 'sec-fetch-dest': 'empty', ...(init.headers as Record<string, string>) },
					}),
				);
			}

			/** The same url on the app's origin, as a Request. */
			function toApp(request: Request) {
				const { pathname, search } = new URL(request.url);
				return new Request(new URL(pathname + search, appOrigin()), request);
			}

			const forms: [string, typeof endpointFunction][] = [
				['a string', appOrigin],
				['a promise of a string', async () => appOrigin()],
				['a Request', toApp],
				['a promise of a Request', async (request) => toApp(request)],
			];

			for (const [form, endpoint] of forms) {
				describe(`that return ${form}`, () => {
					beforeEach(() => {
						endpointFunction = endpoint;
					});

					it(`should serve a data request`, async () => {
						const requests = mockApp(
							() => new Response('<html>data</html>', { headers: { 'content-type': 'text/html' } }),
						);

						const response = await requestFragment({ headers: { 'x-from-client': 'yes' } });

						expect(response.status).toBe(200);
						expect(await response.text()).toBe('<html>data</html>');
						expect(response.headers.get('x-web-fragment-id')).toBe('test.fragment-endpoint-function');
						expect(requests.map(({ method, url }) => [method, url])).toEqual([['GET', URL_IN_APP]]);
						const { headers } = requests[0];
						expect(headers.get('x-from-client')).toBe('yes');
						expect(headers.get('x-fragment-mode')).toBe('embedded');
						expect(headers.get('x-forwarded-host')).toBe(testHost());
						expect(headers.get('x-color-mode')).toBe('dark');
					});

					it(`should pierce the fragment for a hard navigation`, async () => {
						mockShellAppResponse(
							new Response('<html><body>host</body></html>', { headers: { 'content-type': 'text/html' } }),
						);
						const requests = mockApp(() => new Response('<body>pierced</body>'));

						const response = await requestFragment({ headers: { 'sec-fetch-dest': 'document' } });

						expect(await response.text()).toContain('<wf-document><wf-body>pierced</wf-body></wf-document>');
						expect(requests[0].url).toBe(URL_IN_APP);
					});

					it(`should serve a soft navigation`, async () => {
						mockApp(() => new Response('<body>soft</body>', { headers: { 'content-type': 'text/html' } }));

						const response = await requestFragment({ headers: SOFT_NAV_HEADERS });

						expect(await response.text()).toBe('<wf-body>soft</wf-body>');
					});

					it(`should serve an asset`, async () => {
						mockApp(() => new Response('let a;', { headers: { 'content-type': 'text/javascript' } }));

						const response = await requestFragment({ headers: { 'sec-fetch-dest': 'script' } });

						expect(await response.text()).toBe('let a;');
						expect(response.headers.get('content-type')).toBe('text/javascript');
					});

					it(`should send the body of a POST request`, async () => {
						const requests = mockApp(async (request) => new Response(`got ${await request.text()}`));

						const response = await requestFragment({
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: '{"hello":"world"}',
						});

						expect(await response.text()).toBe('got {"hello":"world"}');
						expect(requests[0].method).toBe('POST');
						expect(requests[0].headers.get('content-type')).toBe('application/json');
					});

					it(`should send headers that the function set on the request it received`, async () => {
						endpointFunction = (request, init) => {
							request.headers.set('x-api-key', 'secret');
							return endpoint(request, init);
						};
						const requests = mockApp();

						await requestFragment();

						expect(requests[0].headers.get('x-api-key')).toBe('secret');
					});

					it(`should call onEndpointFetchError when the request fails`, async () => {
						mockApp(() => {
							throw new Error('the app is unavailable');
						});

						const response = await requestFragment();

						expect(response.status).toBe(503);
						expect(await response.text()).toBe('endpoint function fallback');
						expect((endpointFunctionError as Error).message).toBe(
							isWebMiddleware ? 'the app is unavailable' : 'fetch failed',
						);
					});

					// on Node.js, compression.spec.ts tests a client that leaves
					if (environment === 'web' || environment === 'service-worker') {
						it(`should abort the request when the client aborts`, async () => {
							const requests = mockApp();
							const abortController = new AbortController();

							await requestFragment({ signal: abortController.signal });

							expect(requests[0].signal.aborted).toBe(false);
							abortController.abort();
							expect(requests[0].signal.aborted).toBe(true);
						});
					}

					if (environment === 'service-worker') {
						it(`should turn a redirect that it followed into a redirect on the app origin`, async () => {
							mockApp(() => {
								const target = new Response('redirect target');
								Object.defineProperty(target, 'redirected', { value: true });
								Object.defineProperty(target, 'url', { value: `${APP_ORIGIN}/endpoint-function/target?x=1` });
								return target;
							});

							const response = await requestFragment({ headers: SOFT_NAV_HEADERS });

							expect(response.status).toBe(302);
							expect(response.headers.get('location')).toBe('http://localhost/endpoint-function/target?x=1');
						});
					} else {
						it(`should pass a redirect on, and not follow it`, async () => {
							mockApp(() => new Response(null, { status: 307, headers: { location: '/endpoint-function/target' } }));

							const response = await requestFragment({ redirect: 'manual' });

							expect(response.status).toBe(307);
							expect(response.headers.get('location')).toBe('/endpoint-function/target');
							expect(fetchMock.mock.calls).toHaveLength(1);
							if (isWebMiddleware) expect(fetchMock.mock.calls[0][1]).toEqual({ redirect: 'manual' });
						});
					}
				});
			}

			if (environment === 'web') {
				it(`should keep a path with repeated slashes on the returned origin`, async () => {
					const catchAllGateway = new FragmentGateway();
					catchAllGateway.registerFragment({
						fragmentId: 'test.catch-all',
						routes: {},
						endpoint: () => APP_ORIGIN,
					});
					const requests = mockApp();

					// the fragment's own fetch() call reaches it whatever the path
					const response = await getWebMiddleware(catchAllGateway)(
						new Request('http://localhost//assets/app.js?v=1', {
							headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'test.catch-all' },
						}),
						() => Promise.reject(new Error('the app shell should not be called')),
					);

					expect(await response.text()).toBe('from the app');
					expect(requests[0].url).toBe(`${APP_ORIGIN}//assets/app.js?v=1`);
				});
			}

			it(`should send the url, method, headers and body of a Request`, async () => {
				endpointFunction = () =>
					new Request(`${appOrigin()}/other/path?z=2`, {
						method: 'PUT',
						headers: { 'x-custom': 'custom', 'content-type': 'text/plain' },
						body: 'other body',
						redirect: 'follow',
					});
				const requests = mockApp(async (request) => new Response(await request.text()));

				const response = await requestFragment();

				expect(await response.text()).toBe('other body');
				expect(requests[0].url).toBe(`${APP_ORIGIN}/other/path?z=2`);
				expect(requests[0].method).toBe('PUT');
				expect(requests[0].headers.get('content-type')).toBe('text/plain');
				expect(requests[0].headers.get('x-custom')).toBe('custom');
				// the gateway decides about redirects, whatever the Request says (on Node.js it doesn't send it with fetch())
				if (isWebMiddleware) {
					expect(fetchMock.mock.calls[0][1]).toEqual({
						redirect: environment === 'service-worker' ? 'follow' : 'manual',
					});
				}
			});

			it(`should ${environment === 'service-worker' ? 'send' : 'call onEndpointFetchError for'} a Request with redirect: 'error'`, async () => {
				endpointFunction = (request) => new Request(toApp(request), { redirect: 'error' });
				mockApp();

				const response = await requestFragment();

				if (environment === 'service-worker') {
					// a Service Worker handles redirects the way the page's request asked for
					expect(await response.text()).toBe('from the app');
					expect(fetchMock.mock.calls[0][1]).toEqual({ redirect: 'follow' });
				} else {
					expect(response.status).toBe(503);
					expect((endpointFunctionError as Error).message).toBe(
						'Web Fragments: the endpoint function of fragment "test.fragment-endpoint-function" returned a Request with ' +
							"redirect: 'error', but the gateway always passes redirects on to the browser. Remove the redirect option.",
					);
					expect(fetchMock).not.toHaveBeenCalled();
				}
			});

			it(`should add the gateway's headers, but not the visitor's, to a Request built from scratch`, async () => {
				endpointFunction = () => new Request(`${appOrigin()}/`, { headers: { 'x-custom': 'custom' } });
				const requests = mockApp();

				await requestFragment({
					method: 'POST',
					headers: {
						cookie: 'session=1',
						authorization: 'Bearer visitor',
						'x-from-client': 'yes',
						'content-type': 'application/json',
						'accept-encoding': 'zstd, br',
					},
					body: '{"hello":"world"}',
				});

				expect(requests[0].method).toBe('GET');
				const headers = Object.fromEntries(requests[0].headers);
				delete headers.host;
				delete headers.connection;
				expect(headers).toEqual({
					// not private, and the gateway negotiates it: the response goes to this client as it is
					'accept-encoding': 'zstd, br',
					'accept-language': 'sk-SK',
					'sec-fetch-dest': 'empty',
					'x-color-mode': 'dark',
					'x-custom': 'custom',
					'x-forwarded-host': testHost(),
					'x-forwarded-proto': 'http',
					'x-fragment-mode': 'embedded',
				});
			});

			it(`should keep a Request's own values of the gateway's headers`, async () => {
				endpointFunction = () =>
					new Request(`${appOrigin()}/`, {
						headers: { 'x-forwarded-host': 'shop.example.com', 'x-color-mode': '', cookie: 'session=2' },
					});
				const requests = mockApp();

				await requestFragment({ headers: { cookie: 'session=1' } });

				expect(requests[0].headers.get('x-forwarded-host')).toBe('shop.example.com');
				expect(requests[0].headers.get('x-color-mode')).toBe('');
				expect(requests[0].headers.get('cookie')).toBe('session=2');
				expect(requests[0].headers.get('x-fragment-mode')).toBe('embedded');
			});

			it(`should not send the visitor's headers that a function deleted from the Request it returns`, async () => {
				endpointFunction = (request) => {
					const appRequest = toApp(request);
					appRequest.headers.delete('cookie');
					appRequest.headers.delete('authorization');
					return appRequest;
				};
				const requests = mockApp();

				await requestFragment({
					headers: { cookie: 'session=1', authorization: 'Bearer visitor', 'x-from-client': 'yes' },
				});

				expect(requests[0].headers.has('cookie')).toBe(false);
				expect(requests[0].headers.has('authorization')).toBe(false);
				expect(requests[0].headers.get('x-from-client')).toBe('yes');
			});

			for (const [form, result] of [
				['a string', appOrigin],
				['a Request', toApp],
				['a Request built from scratch', () => new Request(appOrigin())],
			] as [string, typeof endpointFunction][]) {
				it(`should not send a header that a function deleted from the received request when it returns ${form}`, async () => {
					endpointFunction = (request, init) => {
						request.headers.delete('cookie');
						request.headers.delete('x-color-mode');
						return result(request, init);
					};
					const requests = mockApp();

					await requestFragment({ headers: { cookie: 'session=1' } });

					expect(requests[0].headers.has('cookie')).toBe(false);
					expect(requests[0].headers.has('x-color-mode')).toBe(false);
					expect(requests[0].headers.get('x-fragment-mode')).toBe('embedded');
				});
			}

			it(`should not change the Request that the function returned`, async () => {
				const returned = new Request(`${appOrigin()}/`, { headers: { 'accept-encoding': 'zstd' } });
				endpointFunction = () => returned;
				const requests = mockApp();

				await requestFragment({ headers: { 'accept-encoding': 'gzip' } });

				expect(Object.fromEntries(returned.headers)).toEqual({ 'accept-encoding': 'zstd' });
				expect(requests[0].headers.get('accept-encoding')).toBe('gzip');
			});

			it(`should let a function read the body of a clone`, async () => {
				endpointFunction = async (request) => {
					const { app } = await request.clone().json();
					return app === 'one' ? appOrigin() : 'http://unexpected.test';
				};
				mockApp(async (request) => new Response(await request.text()));

				const response = await requestFragment({ method: 'POST', body: '{"app":"one"}' });

				expect(await response.text()).toBe('{"app":"one"}');
			});

			for (const [form, result] of [
				['a Response', () => new Response('answer', { status: 201 })],
				['a promise of a Response', async () => new Response('answer', { status: 201 })],
				[
					'a Response from another implementation',
					() => {
						const { status, headers, body } = new Response('answer', { status: 201 });
						return { status, headers, body } as Response;
					},
				],
			] as [string, () => Response | Promise<Response>][]) {
				it(`should serve ${form} without sending a request`, async () => {
					endpointFunction = result;

					const response = await requestFragment();

					expect(response.status).toBe(201);
					expect(await response.text()).toBe('answer');
					expect(fetchMock).not.toHaveBeenCalled();
				});
			}

			for (const [returned, shown] of [
				[`${APP_ORIGIN}/apps/one`, `${APP_ORIGIN}/apps/one`],
				[`${APP_ORIGIN}/?x=1`, `${APP_ORIGIN}/?x=1`],
				[`${APP_ORIGIN}#hash`, `${APP_ORIGIN}#hash`],
				['http://user:password@app.test', 'http://***@app.test'],
				['/apps/one', '/apps/one'],
				['app.test:1234', 'app.test:1234'],
				['ftp://app.test', 'ftp://app.test'],
				['', ''],
				// the default error page shows the message as html in development
				['<img src=x onerror=alert(1)>', '\\u003cimg src=x onerror=alert(1)>'],
			]) {
				it(`should call onEndpointFetchError when a function returns the string "${returned}"`, async () => {
					endpointFunction = () => returned;

					const response = await requestFragment();

					expect(response.status).toBe(503);
					expect(await response.text()).toBe('endpoint function fallback');
					expect((endpointFunctionError as Error).message).toBe(
						`Web Fragments: the endpoint function of fragment "test.fragment-endpoint-function" returned the string "${shown}", ` +
							'but a string must be an http: or https: origin, such as "https://shop.example.com". The gateway adds the ' +
							'path and query of the request itself. To change the path, return a Request.',
					);
					expect(fetchMock).not.toHaveBeenCalled();
				});
			}

			for (const [returned, shown] of [
				[undefined, 'undefined'],
				[null, 'null'],
				[42, 'number'],
				[new URL(APP_ORIGIN), 'URL'],
				[{ url: APP_ORIGIN, headers: {} }, 'Object'],
				[Object.create(null), 'an object'],
			]) {
				it(`should call onEndpointFetchError when a function returns ${shown}`, async () => {
					endpointFunction = () => returned as string;

					const response = await requestFragment();

					expect(response.status).toBe(503);
					expect((endpointFunctionError as Error).message).toBe(
						'Web Fragments: the endpoint function of fragment "test.fragment-endpoint-function" must return a string (the ' +
							'origin to send the request to), a Request (an instance of the global Request class) or a Response, or a ' +
							`promise of one of them, but it returned ${shown}.`,
					);
					expect(fetchMock).not.toHaveBeenCalled();
				});
			}

			it(`should pierce the onEndpointFetchError response when a function returns something invalid`, async () => {
				endpointFunction = () => `${APP_ORIGIN}/path`;
				mockShellAppResponse(
					new Response('<html><body>host</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await requestFragment({ headers: { 'sec-fetch-dest': 'document' } });

				expect(response.status).toBe(200);
				expect(await response.text()).toContain('<wf-document>endpoint function fallback</wf-document>');
			});
		});

		let server: http.Server;

		beforeEach(async () => {
			if (!isWebMiddleware) {
				const origins = new Map<string, string>();
				for (const origin of [
					'http://foo.test:1234',
					'http://bar.test:4321',
					'http://unpierced.test:1234',
					'http://search.test:1234',
					'http://dupe-a.test:1234',
					'http://dupe-b.test:1234',
					'http://app.test:1234',
				]) {
					origins.set(origin, await startOriginServer(origin));
				}
				endpointOf = (origin) => origins.get(origin)!;
			}

			const fragmentGateway = new FragmentGateway();

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-foo',
				piercingClassNames: ['foo'],
				// its files are in /__wf/test.fragment-foo/, which needs no pattern. Some tests request other urls under /foo/
				// without a header
				routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
				endpoint: endpointOf('http://foo.test:1234'),
				upstream: endpointOf('http://foo.test:1234'),
				forwardFragmentHeaders: ['x-fragment-version', 'set-cookie'],
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-bar',
				piercingClassNames: ['bar'],
				// some of its files are at a path that it can't move to its directory yet, /bar-static/
				routes: { navigations: ['/bar/:_*'], assets: ['/bar/:_*', '/bar-static/:_*'] },
				endpoint: endpointOf('http://bar.test:4321'),
				upstream: endpointOf('http://bar.test:4321'),
				// the x-web-fragment headers are reserved, so they aren't forwarded
				forwardFragmentHeaders: ['x-fragment-version', 'x-web-fragment', 'x-web-fragment-id', 'x-web-fragment-foo'],
				exportNamedIframes: true,
				nestedIframeLoadTimeout: 30_000,
				onEndpointFetchError: async (...args) => {
					if (!customFragmentBarOnEndpointFetchError) {
						return {
							response: new Response(
								`customFragmentBarOnEndpointFetchError not defined! Error url: ${args[0].url}\n${args[1] instanceof Response ? await args[1].text() : args[1]}`,
								{ status: 500 },
							),
						};
					}
					return customFragmentBarOnEndpointFetchError(...args);
				},
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-baz-fetcher',
				piercingClassNames: ['baz'],
				routes: { navigations: ['/baz/:_*'], assets: ['/baz/:_*'] },
				endpoint: async function bazFetcher(request: Request) {
					return new Response(`baz fetcher response to (${request.method} ${new URL(request.url).pathname})`, {
						status: 200,
					});
				} as typeof fetch,
				fragmentRealmHeaders: {
					'Content-Security-Policy': "'default-src 'self'; img-src 'self' example.com'",
					'content-type': 'application/xhtml+xml',
					'custom-header-1': 'value-1',
					'custom-header-2': 'value-2',
				},
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-endpoint-function',
				routes: { navigations: ['/endpoint-function/:_*'], assets: ['/endpoint-function/:_*'] },
				endpoint: (request, init) => endpointFunction(request, init),
				onEndpointFetchError: (_request, responseOrError) => {
					endpointFunctionError = responseOrError;
					return { response: new Response('endpoint function fallback', { status: 503 }) };
				},
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-configurable-fetcher',
				endpoint: async function configurableFetcher(request: Request) {
					return configurableFetcherResponse(request);
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.unpierced-fragment',
				piercing: false,
				piercingClassNames: [],
				routes: { navigations: ['/unpierced/:_*'], assets: ['/unpierced/:_*'] },
				endpoint: endpointOf('http://unpierced.test:1234'),
				upstream: endpointOf('http://unpierced.test:1234'),
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.fragment-search',
				routes: { navigations: ['/search-page?fragment=search'], assets: ['/search-page?fragment=search'] },
				endpoint: endpointOf('http://search.test:1234'),
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.dupe-fragment-a',
				routes: { navigations: ['/dupe/'], assets: ['/dupe/'] },
				endpoint: endpointOf('http://dupe-a.test:1234'),
			});

			fragmentGateway.registerFragment({
				fragmentId: 'test.dupe-fragment-b',
				routes: { navigations: ['/dupe/'], assets: ['/dupe/'] },
				endpoint: endpointOf('http://dupe-b.test:1234'),
			});

			switch (environment) {
				case 'web': {
					const webMiddleware = getWebMiddleware(fragmentGateway, {
						mode: 'development',
						additionalHeaders: {
							'accept-language': 'sk-SK',
							'x-color-mode': 'dark',
						},
					});

					// The web case is simple and doesn't even require an HTTP server.
					// We simply pass around Requests and Responses.
					testRequest = function webTestRequest(request: Request): Promise<Response> {
						return webMiddleware(request, async function nextFn(shellRequest = request) {
							// read the body like an app's next() that fetches the original request does
							if (shellRequest.method !== 'GET' && shellRequest.method !== 'HEAD') {
								mockShellAppResponse.requestBody = await shellRequest.text();
							}
							const appShellResponse = mockShellAppResponse.getResponse(shellRequest.headers);
							if (!appShellResponse) {
								throw new Error('No app shell response provided, use mockShellAppResponse to set it');
							}
							return appShellResponse;
						});
					};

					break;
				}
				case 'service-worker': {
					const serviceWorkerMiddleware = getWebMiddleware(fragmentGateway, {
						mode: 'development',
						additionalHeaders: {
							'accept-language': 'sk-SK',
							'x-color-mode': 'dark',
						},
					});

					// Like the web case, but the request looks like one that a Service Worker intercepts: the browser adds
					// the Fetch Metadata headers only after the Service Worker, which uses Request.destination instead.
					testRequest = function serviceWorkerTestRequest(request: Request): Promise<Response> {
						const swRequest = toServiceWorkerRequest(request);
						return serviceWorkerMiddleware(swRequest, async function nextFn(shellRequest = swRequest) {
							// read the body like a Service Worker's next() that fetches event.request does
							if (shellRequest.method !== 'GET' && shellRequest.method !== 'HEAD') {
								mockShellAppResponse.requestBody = await shellRequest.text();
							}
							const appShellResponse = mockShellAppResponse.getResponse(shellRequest.headers);
							if (!appShellResponse) {
								throw new Error('No app shell response provided, use mockShellAppResponse to set it');
							}
							return appShellResponse;
						});
					};

					break;
				}
				case 'connect':
				case 'express': {
					// We use an actual connect server here with an ephemeral port
					const app = environment === 'connect' ? connect() : express();

					// fragment gateway middleware
					app.use(
						getNodeMiddleware(fragmentGateway, {
							mode: 'development',
							additionalHeaders: {
								'accept-language': 'sk-SK',
								'x-color-mode': 'dark',
							},
						}),
					);

					// fallback middleware to serve the app shell
					app.use(async (req, resp) => {
						if (req.method !== 'GET' && req.method !== 'HEAD') {
							// read the body a little later, like an app that looks up a session first
							await new Promise((resolve) => setTimeout(resolve, 50));
							mockShellAppResponse.requestBody = await streamConsumers.text(req);
						}
						let appShellResponse = mockShellAppResponse.getResponse(
							new Headers(Object.entries(req.headers).map(([name, value]) => [name, String(value)])),
						);

						if (!appShellResponse) {
							throw new Error('No app shell response provided, use mockShellAppResponse to set it');
						}

						appShellResponse.headers.forEach((value, name) => {
							resp.appendHeader(name, value);
						});
						// resp.statusCode = appShellResponse.status;
						// resp.statusMessage = appShellResponse.statusText;
						// resp.flushHeaders();
						resp.writeHead(appShellResponse.status, appShellResponse.statusText);

						if (appShellResponse.body) {
							// pipeline() does what a careful app does: it destroys the response when the body fails, and stops
							// reading the body when the client goes away
							stream.pipeline(
								stream.Readable.fromWeb(appShellResponse.body as streamWeb.ReadableStream<any>),
								resp,
								() => {},
							);
						} else {
							resp.end();
						}
					});

					// Start server
					server = http.createServer(app);

					let serverStarted = new Promise((resolve) => {
						server.listen(0, '127.0.0.1', () => {
							console.debug(`Server running at http://127.0.0.1:${server.address()!.port}`);
							resolve(void 0);
						});
					});

					await serverStarted;

					testRequest = async function nodeTestRequest(request: Request): Promise<Response> {
						const { pathname, search } = new URL(request.url);
						const newUrl = new URL(`${pathname}${search}`, `http://127.0.0.1:${server.address()!.port}`);

						const requestInit: RequestInit & { duplex?: 'half' } = {
							method: request.method,
							headers: request.headers,
							body: request.body,
							duplex: request.body ? 'half' : undefined,
							mode: request.mode,
							credentials: request.credentials,
							cache: request.cache,
							redirect: request.redirect,
							referrer: request.referrer,
							integrity: request.integrity,
							signal: request.signal,
						};

						const newRequest = new Request(newUrl, requestInit);

						// TODO: why not working?
						// fetchMock.dontMockOnce();
						// fetch(newRequest);
						return fetch.unpatchedFetch(newRequest, { redirect: 'manual' });
					};

					break;
				}
			}
		});

		afterEach(() => {
			if (server) {
				server.close();
			}
			for (const originServer of originServers) {
				originServer.close();
				originServer.closeAllConnections();
			}
			originServers = [];
			fetchMock.resetMocks();
			vi.resetModules();
			mockShellAppResponse.response = null;
			mockShellAppResponse.requestBody = null;
			mockShellAppResponse.requestHeaders = null;
			customFragmentBarOnEndpointFetchError = null;
			configurableFetcherResponse = () => new Response('');
			endpointFunction = () => new Response('');
			endpointFunctionError = null;
		});
	});
}

function mockFragmentFooResponse(pathname: string, response: Response) {
	fetchMock.doMockIf('http://foo.test:1234' + pathname, response);
}

function mockFragmentBarResponse(pathname: string, response: Response) {
	fetchMock.doMockIf('http://bar.test:4321' + pathname, response);
}

function mockShellAppResponse(response: Response) {
	mockShellAppResponse.response = response;
}

/** The body of the last request with a body that the app shell received. */
mockShellAppResponse.requestBody = null as string | null;

/** The headers of the last request that the app shell received. */
mockShellAppResponse.requestHeaders = null as Headers | null;

/** Returns the mocked response, or a 304 if the request's If-None-Match matches its ETag, like a real app shell. */
mockShellAppResponse.getResponse = function (requestHeaders: Headers): Response | null {
	mockShellAppResponse.requestHeaders = requestHeaders;
	const r = mockShellAppResponse.response;
	mockShellAppResponse.response = null;
	const etag = r?.headers.get('etag');
	const ifNoneMatch = requestHeaders.get('if-none-match');
	// weak comparison, as RFC 9110 requires for If-None-Match
	const opaqueTag = (tag: string) => tag.trim().replace(/^W\//, '');
	if (r && etag && ifNoneMatch?.split(',').some((tag) => opaqueTag(tag) === opaqueTag(etag))) {
		return new Response(null, { status: 304, headers: { etag } });
	}
	return r;
};

function stripMultipleSpaces(str: string) {
	return str.replace(/\s+/g, ' ');
}

/**
 * Turns a test request into one like a Service Worker sees: without Sec-Fetch-* headers, with the destination that
 * Sec-Fetch-Dest named, and with the mode and redirect mode of a navigation for document and iframe requests.
 */
function toServiceWorkerRequest(request: Request): Request {
	const secFetchDest = request.headers.get('sec-fetch-dest');
	const headers = new Headers(request.headers);
	for (const name of [...headers.keys()]) {
		if (name.startsWith('sec-fetch-')) headers.delete(name);
	}

	const swRequest = new Request(request, { headers });
	const isNavigation = secFetchDest === 'document' || secFetchDest === 'iframe';
	Object.defineProperties(swRequest, {
		destination: { value: !secFetchDest || secFetchDest === 'empty' ? '' : secFetchDest },
		mode: { value: isNavigation ? 'navigate' : swRequest.mode },
		redirect: { value: isNavigation ? 'manual' : swRequest.redirect },
	});
	return swRequest;
}
