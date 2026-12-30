import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { FragmentGateway, type FragmentConfig } from '../../src/gateway/fragment-gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { getWebMiddleware } from '../../src/gateway/middleware/web';
import { WF_DOCUMENT_STYLES, WF_HOST_STYLES } from '../../src/gateway/default-styles';
import { WF_DOCUMENT_STYLES as ELEMENTS_WF_DOCUMENT_STYLES } from '../../src/elements/default-styles';
import connect from 'connect';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import stream from 'node:stream';
import zlib from 'node:zlib';
import streamWeb from 'node:stream/web';
import streamConsumers from 'node:stream/consumers';

const ENCODED_FETCHER_HTML = 'fragment '.repeat(300);
const ENCODED_FETCHER_BODY = `globalThis.encoded = '${'z'.repeat(1000)}';`;
const ENCODED_HTML =
	'<html><head><title>encoded</title><script src="/encoded-html/app.js"></script></head><body><p>encoded fragment</p></body></html>';
const ENCODED_JSON = '{"encoded":true}';
// binary bytes in a coding nobody decodes, containing tags the html rewriter would rewrite if it ran over them
const UNDECODABLE_BYTES = new Uint8Array([0x00, 0xff, ...new TextEncoder().encode('<body>opaque</body>'), 0x01, 0xfe]);
// starts like gzip (magic bytes) but isn't valid gzip
const MALFORMED_GZIP_BYTES = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02, 0x03, 0x04]);
const ENCODED_FALLBACK_HTML = '<p>encoded fallback</p>';
// what a fetcher that wraps fetch() returns: a body that fetch() already decoded, with the encoded payload's headers
const STALE_HEADERS_HTML =
	'<html><head><script src="/encoded-html/app.js"></script></head><body><p>stale headers</p></body></html>';

// what <web-fragment-host> sends for a soft navigation; a fetch() without X-Fragment-Mode is a data request
const SOFT_NAV_HEADERS = { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' };

async function encode(content: string | Uint8Array, coding: string): Promise<Uint8Array> {
	if (coding === 'br') return zlib.brotliCompressSync(content);
	const stream = new Blob([content]).stream().pipeThrough(new CompressionStream(coding as CompressionFormat));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Applies stacked codings in the order they're listed, like a server would for `content-encoding: a, b`. */
async function encodeStacked(text: string, codings: string[]): Promise<Uint8Array> {
	let content: string | Uint8Array = text;
	for (const coding of codings) content = await encode(content, coding);
	return content as Uint8Array;
}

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
			fragmentId: 'cart',
			routePatterns: ['/cart/:_*'],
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
				' "cart". Please use `onEndpointFetchError` instead. `onSsrFetchError` will be removed in 1.0.',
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
			((req: Request, responseOrError: Response | Error) => Promise<{ response: Response }>) | null = null;
		// what the fragmentConfigurableFetcher endpoint returns
		let configurableFetcherResponse: (request: Request) => Response | Promise<Response> = () => new Response('');
		// the endpoint of fragmentEndpointFunction, and the last error its onEndpointFetchError was called with
		let endpointFunction: Extract<FragmentConfig['endpoint'], Function> = () => new Response('');
		let endpointFunctionError: Response | Error | null = null;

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
			it(`should pierce a decoded fragment response that still carries stale encoding headers`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentFooResponse(
					'/foo',
					new Response('<p>decoded foo fragment</p>', {
						headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': '7' },
					}),
				);

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBeNull();
				expect(await response.text()).toContain('<wf-document><p>decoded foo fragment</p></wf-document>');
			});

			it(`should decode a still-encoded fetcher fragment before piercing it`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/encoded-page/x', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBeNull();
				const body = await response.text();
				expect(body).toContain('<wf-document><p>' + ENCODED_FETCHER_HTML + '</p></wf-document>');
				expect(body).toContain('legacy host content');
			});

			it(`should decode a still-deflated fetcher fragment before piercing it`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/deflated-page/x', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toContain('<wf-document><p>' + ENCODED_FETCHER_HTML + '</p></wf-document>');
			});

			it(`should only ask a fetcher for codings it can decode before piercing it`, async () => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);

				const response = await testRequest(
					new Request('http://localhost/negotiated-page/x', {
						headers: { 'sec-fetch-dest': 'document', 'accept-encoding': 'gzip, deflate, br, zstd' },
					}),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toContain('<wf-document><p>' + ENCODED_FETCHER_HTML + '</p></wf-document>');
			});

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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('fragmentFoo');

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
					`<html><body>legacy host content<web-fragment-host class="bar" fragment-id="fragmentBar" export-named-iframes="true" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>bar fragment</p></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(response2.headers.get('x-web-fragment-id')).toBe('fragmentBar');

				// make one last request, but this time pull the fragment request from a fetcher function
				mockShellAppResponse(
					new Response(`<html><body>legacy host content</body></html>`, { headers: { 'content-type': 'text/html' } }),
				);
				const response3 = await testRequest(
					new Request('http://localhost/baz', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response3.status).toBe(200);
				expect(await response3.text()).toBe(
					`<html><body>legacy host content<web-fragment-host class="baz" fragment-id="fragmentBazFetcher" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>baz fetcher response to (GET /baz)</wf-document></template></web-fragment-host></body></html>`,
				);
				expect(response3.headers.get('x-web-fragment-id')).toBe('fragmentBazFetcher');
			});

			it(`should match a fragment and return html that combines the SSR-ed app shell and fragment payloads`, async () => {
				mockShellAppResponse(
					new Response(
						'<html><body>legacy host content<web-fragment fragment-id="fragmentFoo"></web-fragment></body></html>',
						{ headers: { 'content-type': 'text/html' } },
					),
				);
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(
					`<html><body>legacy host content<web-fragment fragment-id="fragmentFoo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></template></web-fragment></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
				expect(response.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><wf-html><wf-head><title>test</title></wf-head><wf-body>hello</wf-body></wf-html></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><wf-html lang="en-US"><wf-head data-foo="bar"><meta>some head content</meta></wf-head><wf-body class="foo"><p>foo fragment</p></wf-body></wf-html></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(response.headers.get('content-type')).toBe('text/html');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest');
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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></body></html>`,
				);
			});

			describe('an app shell with more than one bound <web-fragment> for the fragment', () => {
				const shell =
					'<html><body>shell content<web-fragment fragment-id="fragmentFoo"></web-fragment>between<web-fragment fragment-id="fragmentFoo"></web-fragment><web-fragment fragment-id="fragmentFoo"></web-fragment></body></html>';
				const piercedElement = `<web-fragment fragment-id="fragmentFoo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></template></web-fragment>`;
				const message =
					'Web Fragments: the app shell for /foo contains more than one bound <web-fragment fragment-id="fragmentFoo">. ' +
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
					const duplicateElement = `<web-fragment fragment-id="fragmentFoo"><template shadowrootmode="open"><p data-wf-duplicate style="color: #b00020; font: 14px/1.4 sans-serif;">${shownMessage}</p></template></web-fragment>`;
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
						fragmentId: 'fragmentFoo',
						piercingClassNames: ['foo'],
						routePatterns: ['/foo'],
						endpoint: 'http://foo.test:1234',
					});
					const middleware = getWebMiddleware(productionGateway, { mode: 'production' });
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await middleware(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
						async () => new Response(shell, { headers: { 'content-type': 'text/html' } }),
					);

					const emptyElement = '<web-fragment fragment-id="fragmentFoo"></web-fragment>';
					expect(await response.text()).toBe(
						`<html><body>shell content${piercedElement}between${emptyElement}${emptyElement}</body></html>`,
					);
					expect(consoleError.mock.calls).toEqual([[message]]);
				});

				it(`should ignore an element in a <template>`, async () => {
					const element = '<web-fragment fragment-id="fragmentFoo"></web-fragment>';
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

					const html = await servePage('/foo', page('<web-fragment fragment-id="fragmentFoo"></web-fragment>'));

					expect(html).toBe(page(piercedElement));
					expect(consoleError).not.toHaveBeenCalled();
				});
			});

			it(`should pierce the fragment into its bound <web-fragment> only, not into the unbound ones`, async () => {
				const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
				try {
					const unbound = (sku: number) =>
						`<web-fragment fragment-id="fragmentFoo" src="/foo/card?sku=${sku}"></web-fragment>`;
					mockShellAppResponse(
						new Response(
							`<html><body>${unbound(1)}<web-fragment fragment-id="fragmentFoo"></web-fragment>${unbound(2)}</body></html>`,
							{ headers: { 'content-type': 'text/html' } },
						),
					);
					mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);

					expect(await response.text()).toBe(
						`<html><body>${unbound(1)}<web-fragment fragment-id="fragmentFoo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></template></web-fragment>${unbound(2)}</body></html>`,
					);
					expect(consoleError).not.toHaveBeenCalled();
				} finally {
					consoleError.mockRestore();
				}
			});

			// https://github.com/web-fragments/web-fragments/issues/373
			describe('streaming', () => {
				const shell =
					'<html><body>shell content<web-fragment fragment-id="fragmentFoo"></web-fragment>after the fragment</body></html>';
				const pierced = (fragmentHtml: string) =>
					`<html><body>shell content<web-fragment fragment-id="fragmentFoo"><template shadowrootmode="open"><web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${fragmentHtml}</wf-document></template></web-fragment-host></template></web-fragment>after the fragment</body></html>`;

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
							'<html><body><!--wf-fragment-forged-->shell content<web-fragment fragment-id="fragmentFoo"></web-fragment>after the fragment</body></html>',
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

						// the gateway says which fragment failed, once, on every runtime
						expect(consoleError.mock.calls).toEqual([
							[
								'WF Gateway: the response of fragment "fragmentFoo" failed, aborted the page',
								new Error('fragment connection reset'),
							],
						]);
					} finally {
						process.off('unhandledRejection', onProcessError);
						process.off('uncaughtException', onProcessError);
						consoleError.mockRestore();
					}
				});

				// HTMLRewriter refuses to rewrite these tags, because it can't tell how a browser reads what follows them
				for (const [name, html, expected] of [
					[
						'a <title> in a <select>',
						'<p>a</p><select><option>b<title>c</title></select><p>d</p>',
						'<p>a</p><select><option>b',
					],
					[
						'a <STYLE> with attributes in an <option>',
						'<div title="<title>"><select><option><STYLE media="all">a{}</STYLE></select>',
						'<div title="<title>"><select><option>',
					],
					[
						'an ambiguous tag in nested templates',
						'<template><i>a</i><template><select><title>b</title></select></template></template><p>c</p>',
						'<template><i>a</i><template><select></template></template>',
					],
				] as const) {
					it(`should end a fragment before ${name}, and send the rest of the app shell`, async () => {
						const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
						try {
							const bytes = new TextEncoder().encode(html);
							const splitAt = (index: number) =>
								new Response(
									new ReadableStream<Uint8Array>({
										start(controller) {
											if (index) controller.enqueue(bytes.slice(0, index));
											controller.enqueue(bytes.slice(index));
											controller.close();
										},
									}),
									{ headers: { 'content-type': 'text/html' } },
								);
							// the result doesn't depend on how the network splits the html
							for (let index = 0; index < bytes.length; index++) {
								mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
								mockFragmentFooResponse('/foo', splitAt(index));
								const page = await testRequest(
									new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
								);
								expect(page.status).toBe(200);
								expect(await page.text()).toBe(pierced(expected));
							}
							// the gateway says once per page which fragment and tag it is
							expect(consoleError).toHaveBeenCalledTimes(bytes.length);
							expect(consoleError.mock.lastCall![0]).toMatch(/fragment "fragmentFoo" is cut off/);
							expect(String(consoleError.mock.lastCall![1])).toMatch(/<(title|style)>/);

							mockFragmentFooResponse('/foo', splitAt(0));
							const softNavigation = await testRequest(
								new Request('http://localhost/foo', {
									headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' },
								}),
							);
							expect(await softNavigation.text()).toBe(expected);
						} finally {
							consoleError.mockRestore();
						}
					});
				}

				it(`should end an in-app navigation's html before an ambiguous tag without changing its bytes`, async () => {
					const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						// "é" in ISO-8859-1, which isn't valid UTF-8
						const latin1 = Uint8Array.from('<p>\u00e9</p><select><title>a</title></select>', (char) =>
							char.charCodeAt(0),
						);
						mockFragmentFooResponse(
							'/foo',
							new Response(latin1, { headers: { 'content-type': 'text/html; charset=iso-8859-1' } }),
						);
						const response = await testRequest(
							new Request('http://localhost/foo', {
								headers: { 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' },
							}),
						);
						expect(new TextDecoder('latin1').decode(await response.arrayBuffer())).toBe('<p>\u00e9</p><select>');
					} finally {
						consoleError.mockRestore();
					}
				});

				it(`should keep everything before an ambiguous tag when a long fragment arrives in one chunk`, async () => {
					const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
						mockFragmentFooResponse(
							'/foo',
							new Response('<p>a</p><script></script>'.repeat(50) + '<select><title>b</title></select><p>c</p>', {
								headers: { 'content-type': 'text/html' },
							}),
						);
						const response = await testRequest(
							new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
						);
						expect(await response.text()).toBe(
							pierced('<p>a</p><script type="inert"></script>'.repeat(50) + '<select>'),
						);
					} finally {
						consoleError.mockRestore();
					}
				});

				it(`should not cut a fragment with a <select> and text that looks like an ambiguous tag`, async () => {
					const html =
						'<select title="<title>"><option>a</option></select><style>a{}</style><textarea><title></textarea>1 < 2 <b>c</b><i';
					mockShellAppResponse(new Response(shell, { headers: { 'content-type': 'text/html' } }));
					mockFragmentFooResponse('/foo', new Response(html, { headers: { 'content-type': 'text/html' } }));
					const response = await testRequest(
						new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'document' } }),
					);
					expect(await response.text()).toBe(pierced(html));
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
					expect(pulls).toBeLessThan(environment === 'web' ? 10 : 200);

					await reader.cancel();
					await vi.waitFor(() => expect(fragment.state.cancelled).toBe(true));
				});
			});

			describe('validators of pierced pages', () => {
				const pierced = `<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment v2</p></wf-document></template></web-fragment-host></body></html>`;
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
							fragmentId: 'fragmentFoo',
							piercingClassNames: ['foo'],
							routePatterns: ['/foo/:_*'],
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
						expect(request.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
						return true;
					}
					return false;
				}, new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', {
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'fragmentFoo' },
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
						expect(request.headers.get('x-forwarded-host')).toBe(
							`localhost${server ? ':' + server.address()!.port : ''}`,
						);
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
					`<html><body>app shell<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></body></html>`,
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
					expect(response.headers.get('x-web-fragment-id')).toBe('fragmentBar');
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
					expect(fallbackResponse.headers.get('x-web-fragment-id')).toBe('fragmentBar');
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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document>${
						'<link rel="inert-preload" href="_fragments/foo/preload.js" as="script">' +
						'<link rel="inert-prefetch" href="_fragments/foo/prefetch.js" as="script">' +
						'<link rel="inert-modulepreload" href="_fragments/foo/modulepreload.js" as="script">' +
						'<script type="inert">console.log("regular inline script")</script>' +
						'<script async type="inert">console.log("async inline script")</script>' +
						'<script deferred type="inert">console.log("deferred inline script")</script>' +
						'<script type="inert" data-script-type="module">console.log("regular inline module script")</script>' +
						'<script src="_fragments/foo/test.js" type="inert"></script>' +
						'<script type="inert" src="_fragments/foo/test.js" data-script-type="module"></script>'
					}</wf-document></template></web-fragment-host></body></html>`,
				);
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
							`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></body></html>`,
						);
						expect(response.headers.get('x-web-fragment-id')).toBe('fragmentFoo');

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
					expect(stripMultipleSpaces(await response.text())).toBe(
						stripMultipleSpaces(`<html><body>app shell 🙂<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>Failed to fetch fragment!<br>
								Endpoint: http://foo.test:1234<br>
								Request: GET http://localhost${server ? ':' + server.address()!.port : ''}/foo<br>
								Response: HTTP 500 <br>fragment failed to render 🙈</p></wf-document></template></web-fragment-host></body></html>`),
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
					expect(stripMultipleSpaces(await response.text())).toBe(
						stripMultipleSpaces(`<html><body>app shell 🙂<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>Failed to fetch fragment!<br>
								Endpoint: http://foo.test:1234<br>
								Request: GET http://localhost${server ? ':' + server.address()!.port : ''}/foo<br>
								Response: HTTP 302 <br>
								Location: /foo/bar<br></p></wf-document></template></web-fragment-host></body></html>`),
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
							`<html><body>app shell 🙂<web-fragment-host class="bar" fragment-id="fragmentBar" export-named-iframes="true" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>custom error: Fetching Bar fragment failed!<br>url: http://localhost${server ? ':' + server.address()!.port : ''}/bar<br>error: fragment failed to render 🙈</p></wf-document></template></web-fragment-host></body></html>`,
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
					fetchMock.doMockIf('http://bar.test:4321/_fragment/bar/image.jpg', () => {
						throw new Error('fragment server unavailable');
					});

					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('custom unavailable', {
							status: 503,
							headers: { 'content-type': 'text/plain' },
						}),
					});

					const response = await testRequest(
						new Request('http://localhost/_fragment/bar/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
					);

					expect(response.status).toBe(503);
					expect(await response.text()).toBe('custom unavailable');
					expect(response.headers.get('x-web-fragment-id')).toBe('fragmentBar');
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
						expect(response.headers.get('x-web-fragment-id')).toBe('fragmentBar');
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
						fragmentId: 'fragmentSlowError',
						piercingClassNames: [],
						routePatterns: ['/slow-error'],
						// the body of this response never ends
						endpoint: async () => new Response(new ReadableStream(), { status: 500 }),
					});
					const middleware = getWebMiddleware(productionGateway, { mode: 'production' });

					const response = await middleware(
						new Request('http://localhost/slow-error', { headers: { 'sec-fetch-dest': 'document' } }),
						async () => new Response('<html><body></body></html>', { headers: { 'content-type': 'text/html' } }),
					);

					expect(response.status).toBe(200);
					expect(await response.text()).toContain('<p>There was a problem fulfilling your request.</p>');
				});

				it('should keep the error response to a soft navigation if the fragment has no onEndpointFetchError', async () => {
					mockFragmentFooResponse(
						'/foo/some/path',
						new Response('<p>no such foo</p>', { status: 404, headers: { 'content-type': 'text/html' } }),
					);

					const response = await testRequest(
						new Request('http://localhost/foo/some/path', { headers: SOFT_NAV_HEADERS }),
					);

					expect(response.status).toBe(404);
					expect(await response.text()).toBe('<p>no such foo</p>');
				});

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
					fetchMock.doMockIf('http://bar.test:4321/_fragment/bar/image.jpg', () => {
						throw new Error('fragment server unavailable');
					});
					customFragmentBarOnEndpointFetchError = async () => ({
						response: new Response('override unavailable', { status: 503 }),
						overrideResponse: true,
					});
					const response = await testRequest(
						new Request('http://localhost/_fragment/bar/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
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
				if (environment === 'web' || environment === 'service-worker') {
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
								fragmentId: 'fragmentFoo',
								routePatterns: ['/foo/:_*'],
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
						`<html><head><style>${WF_HOST_STYLES}</style><style>.appStyle { color: red }</style></head><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>foo fragment</p></wf-document></template></web-fragment-host></body></html>`,
					);
				});
			});
		});

		describe(`fragment iframe requests`, () => {
			it(`should serve a blank html document if a request is made by the iframe[src] element`, async () => {
				mockFragmentFooResponse('/foo', new Response('<p>foo fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/foo', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(Object.fromEntries(response.headers.entries())).toMatchObject({
					'content-type': 'text/html;charset=UTF-8',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'fragmentFoo',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
				});

				// make one more request to the second fragment path
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				mockFragmentBarResponse('/bar', new Response('<p>bar fragment</p>'));

				const response2 = await testRequest(
					new Request('http://localhost/bar', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response2.status).toBe(200);
				expect(await response2.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(Object.fromEntries(response2.headers.entries())).toMatchObject({
					'content-type': 'text/html;charset=UTF-8',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'fragmentBar',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
				});
			});

			it('should support adding additional response headers to the iframe response', async () => {
				mockFragmentFooResponse('/baz', new Response('<p>baz fragment</p>'));

				const response = await testRequest(
					new Request('http://localhost/baz', { headers: { 'sec-fetch-dest': 'iframe' } }),
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(`<!doctype html><title>Web Fragments: reframed</title>`);
				expect(Object.fromEntries(response.headers.entries())).toMatchObject({
					// over-written by the fragment config
					'content-type': 'application/xhtml+xml',
					vary: 'sec-fetch-dest',
					'x-web-fragment-id': 'fragmentBazFetcher',
					'cache-control': 'max-age=3600, public, stale-while-revalidate=31536000',
					// added by the fragment config
					'custom-header-1': 'value-1',
					'custom-header-2': 'value-2',
					'content-security-policy': "'default-src 'self'; img-src 'self' example.com'",
				});
			});
		});

		describe(`fragment soft navigation html requests`, () => {
			it(`should drop stale encoding headers from a decoded soft navigation response`, async () => {
				mockFragmentFooResponse(
					'/foo/decoded/path',
					new Response('<p>decoded foo</p>', {
						headers: { 'content-type': 'text/html', 'content-encoding': 'br', 'content-length': '5' },
					}),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/foo/decoded/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(softNavResponse.headers.get('content-encoding')).toBeNull();
				expect(await softNavResponse.text()).toBe('<p>decoded foo</p>');
			});

			it(`should tell the browser the fragment's exportNamedIframes config in a soft navigation response`, async () => {
				mockFragmentBarResponse(
					'/bar/some/path',
					new Response('<p>bar</p>', { headers: { 'content-type': 'text/html' } }),
				);

				const softNavResponse = await testRequest(
					new Request('http://localhost/bar/some/path', { headers: SOFT_NAV_HEADERS }),
				);

				expect(softNavResponse.status).toBe(200);
				expect(softNavResponse.headers.get('x-web-fragment-export-named-iframes')).toBe('true');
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
							// fragmentFoo doesn't set exportNamedIframes, and can't opt in with its own header
							'x-web-fragment-export-named-iframes': 'true',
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
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
				expect(softNavResponse.headers.has('x-web-fragment')).toBe(false);
				expect(softNavResponse.headers.has('x-web-fragment-foo')).toBe(false);
				expect(softNavResponse.headers.has('x-web-fragment-export-named-iframes')).toBe(false);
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
				expect(softNavResponse.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
				// fragmentFoo doesn't set exportNamedIframes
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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>hello foo world!</p></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(hardNavResponse.headers.get('content-type')).toBe('text/html');
				expect(hardNavResponse.headers.get('vary')).toBe('sec-fetch-dest');
				expect(hardNavResponse.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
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
				expect(softNavResponse.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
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
				expect(softNavResponse.headers.get('x-web-fragment-id')).toBe('dupeFragmentA');

				// if requested return dupeB
				const softNavResponseB = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: { ...SOFT_NAV_HEADERS, 'x-web-fragment-id': 'dupeFragmentB' },
					}),
				);

				expect(await softNavResponseB.text()).toBe(`<p>Dupe B!</p>`);
				expect(softNavResponseB.headers.get('x-web-fragment-id')).toBe('dupeFragmentB');
				expect(softNavResponseB.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');

				// if requested return dupeA
				const softNavResponseA = await testRequest(
					new Request('http://localhost/dupe/', {
						headers: { ...SOFT_NAV_HEADERS, 'x-web-fragment-id': 'dupeFragmentA' },
					}),
				);

				expect(await softNavResponseA.text()).toBe(`<p>Dupe A!</p>`);
				expect(softNavResponseA.headers.get('x-web-fragment-id')).toBe('dupeFragmentA');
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
				expect(softNavResponse.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');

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
					`<html><body>legacy host content<web-fragment-host class="foo" fragment-id="fragmentFoo" data-piercing="true"><template shadowrootmode="open"><style>${WF_DOCUMENT_STYLES}</style><wf-document><p>hello foo world!</p></wf-document></template></web-fragment-host></body></html>`,
				);
				expect(hardNavResponse.headers.get('content-type')).toBe('text/html');
				expect(hardNavResponse.headers.get('vary')).toBe('sec-fetch-dest');
			});

			it(`should append x-forwarded-host and x-forwarded-proto headers to the SSR request`, async () => {
				fetchMock.doMockIf(
					(request) => {
						if (request.url.toString() === 'http://foo.test:1234/foo/some/path') {
							expect(request.headers.get('x-forwarded-host')).toBe(
								`localhost${server ? ':' + server.address()!.port : ''}`,
							);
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
		describe(`fragment responses with an encoded html body`, () => {
			const decodedCodings = ['gzip', 'deflate', 'gzip,deflate'];

			const pierce = (path: string) => {
				mockShellAppResponse(
					new Response('<html><body>legacy host content</body></html>', { headers: { 'content-type': 'text/html' } }),
				);
				return testRequest(new Request(`http://localhost${path}`, { headers: { 'sec-fetch-dest': 'document' } }));
			};
			const softNavigate = (path: string) =>
				testRequest(new Request(`http://localhost${path}`, { headers: SOFT_NAV_HEADERS }));

			for (const coding of decodedCodings) {
				it(`should decode ${coding} html before prefixing it for a soft navigation`, async () => {
					const response = await softNavigate(`/encoded-html/${coding}`);

					expect(response.status).toBe(200);
					expect(response.headers.get('content-encoding')).toBeNull();
					expect(response.headers.get('etag')).toBe('W/"encoded-bytes"');
					const html = await response.text();
					expect(html).toContain('<wf-head><title>encoded</title>');
					expect(html).toContain('<wf-body><p>encoded fragment</p></wf-body>');
				});

				it(`should decode ${coding} html before piercing it`, async () => {
					const response = await pierce(`/encoded-html/${coding}`);

					expect(response.status).toBe(200);
					const html = await response.text();
					expect(html).toContain('<wf-body><p>encoded fragment</p></wf-body>');
					// neutralizeScriptAndLinkTags could see the script, so it's inert
					expect(html).toContain('type="inert"');
					expect(html).not.toContain('<script src="/encoded-html/app.js"></script>');
				});
			}

			it(`should only ask a fetcher for codings it can decode for a soft navigation`, async () => {
				const response = await testRequest(
					new Request('http://localhost/negotiated-page/x', {
						headers: { ...SOFT_NAV_HEADERS, 'accept-encoding': 'gzip, deflate, br, zstd' },
					}),
				);

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBeNull();
				expect(await response.text()).toBe('<p>' + ENCODED_FETCHER_HTML + '</p>');
			});

			it(`should pierce html that a fetcher already decoded but still labels encoded`, async () => {
				const response = await pierce('/encoded-html/stale');

				expect(response.status).toBe(200);
				const html = await response.text();
				expect(html).toContain('<wf-body><p>stale headers</p></wf-body>');
				expect(html).toContain('type="inert"');
			});

			it(`should drop stale encoding headers from soft navigation html that a fetcher already decoded`, async () => {
				const response = await softNavigate('/encoded-html/stale');

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBeNull();
				expect(response.headers.get('content-length')).toBeNull();
				expect(response.headers.get('etag')).toBe('W/"encoded-bytes"');
				expect(await response.text()).toContain('<wf-body><p>stale headers</p></wf-body>');
			});

			for (const coding of ['x-unknown', 'br']) {
				it(`should serve the fragment fetch error when piercing ${coding} html, which it can't decode`, async () => {
					const html = await (await pierce(`/encoded-html/${coding}`)).text();

					expect(html).toContain('Failed to fetch fragment!');
					expect(html).toContain(`the gateway can't decode content-encoding "${coding}"`);
					expect(html).not.toContain('opaque');
					expect(html).not.toContain('encoded fragment');
				});
			}

			it(`should serve the fragment fetch error when piercing malformed encoded html`, async () => {
				const response = await pierce('/encoded-html/malformed');

				expect(response.status).toBe(200);
				const html = await response.text();
				expect(html).toContain('Failed to fetch fragment!');
				expect(html).toContain('Endpoint: a fetch function<br>');
				expect(html).toContain(`couldn't decode content-encoding "gzip": `);
			});

			it(`should decode an encoded onEndpointFetchError response before piercing it`, async () => {
				const response = await pierce('/encoded-fallback/x');

				expect(response.status).toBe(200);
				const html = await response.text();
				expect(html).toContain(`<wf-document>${ENCODED_FALLBACK_HTML}</wf-document>`);
			});

			it(`should pass br soft navigation html through untouched`, async () => {
				const response = await softNavigate('/encoded-html/br');

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBe('br');
				// the web middleware hands back the raw Response; an HTTP client decodes the body itself
				const body =
					environment === 'web' || environment === 'service-worker'
						? zlib.brotliDecompressSync(await response.arrayBuffer()).toString()
						: await response.text();
				expect(body).toBe(ENCODED_HTML);
			});

			it(`should pass soft navigation html in a coding it can't decode through untouched`, async () => {
				const response = await softNavigate('/encoded-html/x-unknown');

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBe('x-unknown');
				// the html rewriter didn't run over the encoded bytes
				expect(new Uint8Array(await response.arrayBuffer())).toEqual(UNDECODABLE_BYTES);
			});

			it(`should pass malformed encoded soft navigation html through untouched`, async () => {
				const response = await softNavigate('/encoded-html/malformed');

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBe('gzip');
				// an HTTP client tries (and fails) to decode the bytes itself, so only the web middleware exposes them
				if (environment === 'web') {
					expect(new Uint8Array(await response.arrayBuffer())).toEqual(MALFORMED_GZIP_BYTES);
				} else {
					await response.arrayBuffer().catch(() => {});
				}

				// the gateway survived the malformed body and keeps serving requests
				const nextResponse = await softNavigate('/encoded-html/gzip');
				expect(await nextResponse.text()).toContain('<wf-body><p>encoded fragment</p></wf-body>');
			});

			it(`should leave a non-html soft navigation response encoded`, async () => {
				const response = await softNavigate('/encoded-html/gzip/json');

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBe('gzip');
				// the web middleware hands back the raw Response; an HTTP client decodes the body itself
				const body =
					environment === 'web' || environment === 'service-worker'
						? await new Response(response.body!.pipeThrough(new DecompressionStream('gzip'))).text()
						: await response.text();
				expect(body).toBe(ENCODED_JSON);
			});

			if (environment === 'web') {
				it(`should not decode on workerd, where response bodies are already decoded`, async () => {
					vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
					try {
						const response = await softNavigate('/encoded-html/gzip');
						expect(response.headers.get('content-encoding')).toBe('gzip');
					} finally {
						vi.unstubAllGlobals();
					}
				});
			}
		});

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
				expect(response.headers.get('x-web-fragment-id')).toBe('fragmentFoo');
				expect(response.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
			});

			it(`should pass an html response through unchanged`, async () => {
				const html = '<!doctype html><html lang="en"><head><title>t</title></head><body><p>hi</p></body></html>';
				mockFragmentBarResponse('/bar/some/path', new Response(html, { headers: { 'content-type': 'text/html' } }));

				const response = await testRequest(new Request('http://localhost/bar/some/path', { headers: DATA_HEADERS }));

				expect(response.status).toBe(200);
				expect(await response.text()).toBe(html);
				expect(response.headers.get('x-web-fragment-id')).toBe('fragmentBar');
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
				expect(softNavResponse.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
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
					new Request('http://localhost/_fragment/configurable-fetcher/events', {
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

			it(`should pass an encoded html response through like an asset, without decoding it`, async () => {
				const response = await testRequest(
					new Request('http://localhost/encoded-html/gzip', { headers: DATA_HEADERS }),
				);

				expect(response.status).toBe(200);
				expect(response.headers.get('content-encoding')).toBe('gzip');
				expect(response.headers.get('etag')).toBe('"encoded-bytes"');
				// the web middleware hands back the raw Response; an HTTP client decodes the body itself
				const body =
					environment === 'web' || environment === 'service-worker'
						? await new Response(response.body!.pipeThrough(new DecompressionStream('gzip'))).text()
						: await response.text();
				expect(body).toBe(ENCODED_HTML);
			});

			it(`should let a fetcher negotiate the content coding of a data response with the client`, async () => {
				const response = await testRequest(
					new Request('http://localhost/negotiated-page/x', {
						headers: { ...DATA_HEADERS, 'accept-encoding': 'gzip, deflate, br, zstd' },
					}),
				);

				expect(response.status).toBe(200);
				// a soft navigation would have asked for gzip or deflate only, to be able to rewrite the html
				expect(response.headers.get('content-encoding')).toBe('br');
				const body =
					environment === 'web' || environment === 'service-worker'
						? zlib.brotliDecompressSync(await response.arrayBuffer()).toString()
						: await response.text();
				expect(body).toBe('<p>' + ENCODED_FETCHER_HTML + '</p>');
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
				expect(response.headers.get('x-web-fragment-id')).toBe('fragmentSearch');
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
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'dupeFragmentB' },
					}),
				);

				expect(await response.json()).toEqual({ from: 'B' });
				expect(response.headers.get('x-web-fragment-id')).toBe('dupeFragmentB');
				// a request for the same url that names another fragment mustn't get this response from the HTTP cache
				expect(response.headers.get('vary')).toBe('sec-fetch-dest, x-fragment-mode, x-web-fragment-id');
			});

			it(`should warn once and serve the first match when several fragments match and none is the named one`, async () => {
				const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
				fetchMock.doMockIf('http://dupe-a.test:1234/dupe/', () => new Response('{"from":"A"}'));

				for (let i = 0; i < 2; i++) {
					const response = await testRequest(
						new Request('http://localhost/dupe/', {
							headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'fragmentSearch' },
						}),
					);
					expect(await response.json()).toEqual({ from: 'A' });
					expect(response.headers.get('x-web-fragment-id')).toBe('dupeFragmentA');
				}

				expect(warn).toHaveBeenCalledTimes(1);
				expect(warn.mock.calls[0][0]).toContain(
					'a request for "/dupe/" names fragment "fragmentSearch" in its X-Web-Fragment-Id header, but the route' +
						' patterns of fragments "dupeFragmentA", "dupeFragmentB" match its path, and none of them has that id.' +
						' It\'s served by "dupeFragmentA", the first one registered.',
				);
			});

			it(`should serve a request that names an unregistered fragment by its path, without a warning`, async () => {
				// for example a second <web-fragment> instance of a registered fragment, under another fragment-id
				const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
				fetchMock.doMockIf('http://search.test:1234/search-page?fragment=search', () => new Response('search data'));

				const fragmentResponse = await testRequest(
					new Request('http://localhost/search-page?fragment=search', {
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'fragmentSearch2' },
					}),
				);
				expect(await fragmentResponse.text()).toBe('search data');
				expect(fragmentResponse.headers.get('x-web-fragment-id')).toBe('fragmentSearch');

				mockShellAppResponse(new Response('<p>app shell</p>'));
				const appShellResponse = await testRequest(
					new Request('http://localhost/api/user', {
						headers: { 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'fragmentSearch2' },
					}),
				);
				expect(await appShellResponse.text()).toBe('<p>app shell</p>');

				expect(warn).not.toHaveBeenCalled();
			});
		});

		describe(`fragment asset requests`, () => {
			it(`should serve a fragment asset`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse(
					'/_fragment/foo/image.jpg',
					new Response('lol cat img', {
						headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=333', 'custom-header': 'my value' },
					}),
				);

				const imgResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/image.jpg', { headers: { 'sec-fetch-dest': 'image' } }),
				);

				expect(imgResponse.status).toBe(200);
				expect(await imgResponse.text()).toBe(`lol cat img`);
				expect(imgResponse.headers.get('content-type')).toBe('image/jpeg');
				// pass through all custom headers
				expect(imgResponse.headers.get('cache-control')).toBe('max-age=333');

				expect(imgResponse.headers.get('custom-header')).toBe('my value');
				// only data requests and soft navigations vary on how the request was made
				expect(imgResponse.headers.get('vary')).toBeNull();

				// fetch a js file from the fooFragment
				mockFragmentFooResponse(
					'/_fragment/foo/jquery.js',
					new Response('globalThis.$ = () => {};', { headers: { 'content-type': 'text/javascript' } }),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/jquery.js', {
						// let's also set the sec-fetch-dest as the browser would
						headers: { 'sec-fetch-dest': 'script' },
					}),
				);
				expect(jsResponse.status).toBe(200);
				expect(await jsResponse.text()).toBe(`globalThis.$ = () => {};`);
				expect(jsResponse.headers.get('content-type')).toBe('text/javascript');
				expect(jsResponse.headers.get('x-web-fragment-id')).toBe('fragmentFoo');

				// fetch a barFragment path
				mockFragmentBarResponse(
					'/_fragment/bar/image.jpg',
					new Response('bar cat img', {
						headers: { 'content-type': 'image/jpeg', 'x-web-fragment-id': 'spoofed', 'x-web-fragment-foo': 'bar' },
					}),
				);

				const barImgResponse = await testRequest(
					new Request('http://localhost/_fragment/bar/image.jpg', {
						// let's also set the sec-fetch-dest as the browser would
						headers: { 'sec-fetch-dest': 'image' },
					}),
				);

				expect(barImgResponse.status).toBe(200);
				expect(await barImgResponse.text()).toBe(`bar cat img`);
				expect(barImgResponse.headers.get('content-type')).toBe('image/jpeg');
				// the gateway drops the fragment's own reserved x-web-fragment headers
				expect(barImgResponse.headers.get('x-web-fragment-id')).toBe('fragmentBar');
				expect(barImgResponse.headers.has('x-web-fragment-foo')).toBe(false);
			});

			it(`should serve unmodified redirect responses`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse(
					'/_fragment/foo/image.jpg',
					new Response(null, {
						status: 302,
						headers: {
							Location: '/_fragment/foo/image2.jpg',
						},
					}),
				);

				const imgResponse = await testRequest(new Request('http://localhost/_fragment/foo/image.jpg'));

				expect(imgResponse.status).toBe(302);
				expect(imgResponse.headers.get('location')).toBe('/_fragment/foo/image2.jpg');
				// node.js always returns a body equal to an empty string rather than null, is this a bug in the adapter?
				expect(imgResponse.body === null || (await imgResponse.text()) === '').toBe(true);
			});

			it(`should handle 304 responses`, async () => {
				// fetch an image from the fooFragment
				mockFragmentFooResponse('/_fragment/foo/image.jpg', new Response(null, { status: 304 }));

				const imgResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/image.jpg', {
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
						if (request.url.toString() === 'http://foo.test:1234/_fragment/foo/image.jpg') {
							expect(request.headers.get('x-forwarded-host')).toBe(
								`localhost${server ? ':' + server.address()!.port : ''}`,
							);
							expect(request.headers.get('x-forwarded-proto')).toBe('http');
							return true;
						}
						return false;
					},
					new Response('lol cat img', { headers: { 'content-type': 'image/jpeg' } }),
				);

				const imgResponse = await testRequest(new Request('http://localhost/_fragment/foo/image.jpg'));

				expect(imgResponse.status).toBe(200);
			});

			// fetch() decodes compressed bodies but keeps the encoded payload's headers
			// https://github.com/web-fragments/web-fragments/issues/293
			it(`should drop stale content-encoding and content-length headers from a decoded asset response`, async () => {
				const decodedBody = `globalThis.decoded = '${'x'.repeat(1000)}';`;
				mockFragmentFooResponse(
					'/_fragment/foo/decoded.js',
					new Response(decodedBody, {
						headers: {
							'content-type': 'text/javascript',
							'content-encoding': 'gzip',
							'content-length': '42',
							etag: '"gzip-bytes"',
						},
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/decoded.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-encoding')).toBeNull();
				expect(jsResponse.headers.get('content-length')).not.toBe('42');
				// the strong validator described the encoded bytes
				expect(jsResponse.headers.get('etag')).toBe('W/"gzip-bytes"');
				expect(await jsResponse.text()).toBe(decodedBody);
			});

			it(`should keep content-length when the asset response is explicitly identity-encoded`, async () => {
				mockFragmentFooResponse(
					'/_fragment/foo/identity.js',
					new Response('globalThis.identity = true;', {
						headers: { 'content-type': 'text/javascript', 'content-encoding': 'identity', 'content-length': '27' },
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/identity.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-length')).toBe('27');
				expect(await jsResponse.text()).toBe('globalThis.identity = true;');
			});

			it(`should pass through a still-encoded response from a fetcher endpoint untouched`, async () => {
				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/encoding-fetcher/app.js', {
						headers: { 'sec-fetch-dest': 'script' },
					}),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-encoding')).toBe('gzip');
				// the web middleware hands back the raw Response; an HTTP client decodes the body itself
				const body =
					environment === 'web' || environment === 'service-worker'
						? await new Response(jsResponse.body!.pipeThrough(new DecompressionStream('gzip'))).text()
						: await jsResponse.text();
				expect(body).toBe(ENCODED_FETCHER_BODY);
			});

			// https://github.com/web-fragments/web-fragments/issues/321
			for (const [requestType, secFetchDest] of [
				['an asset', 'script'],
				['a data', 'empty'],
			]) {
				it(`should drop stale encoding headers from ${requestType} response that a fetcher already decoded`, async () => {
					const response = await testRequest(
						new Request('http://localhost/_fragment/fetch-wrapping-fetcher/app.js', {
							headers: { 'sec-fetch-dest': secFetchDest },
						}),
					);

					expect(response.status).toBe(200);
					expect(response.headers.get('content-encoding')).toBeNull();
					expect(response.headers.get('content-length')).not.toBe('42');
					expect(response.headers.get('etag')).toBe('W/"gzip-bytes"');
					expect(await response.text()).toBe(ENCODED_FETCHER_BODY);
				});
			}

			// data requests pass through like assets (see #405)
			for (const [requestType, secFetchDest] of [
				['an asset', 'script'],
				['a data', 'empty'],
			]) {
				describe(`encoding headers of a fetcher's response to ${requestType} request`, () => {
					const requestFetcher = (headers: Record<string, string>, init: RequestInit = {}) =>
						testRequest(
							new Request('http://localhost/_fragment/configurable-fetcher/data.json', {
								...init,
								headers: { 'sec-fetch-dest': secFetchDest, ...headers },
							}),
						);

					it(`should keep the encoding headers of a 206 partial response`, async () => {
						// a range from the middle of a gzip body doesn't start with the gzip signature
						const range = (await encode(ENCODED_FETCHER_BODY, 'gzip')).slice(10, 30);
						configurableFetcherResponse = () =>
							new Response(range, {
								status: 206,
								headers: {
									'content-type': 'application/json',
									'content-encoding': 'gzip',
									'content-range': 'bytes 10-29/100',
									'content-length': String(range.length),
								},
							});

						const response = await requestFetcher({ 'accept-encoding': 'gzip' });

						expect(response.status).toBe(206);
						expect(response.headers.get('content-encoding')).toBe('gzip');
						expect(response.headers.get('content-length')).toBe(String(range.length));
						// an HTTP client fails to decode the partial gzip body itself
						await response.arrayBuffer().catch(() => {});
					});

					it(`should keep the encoding headers of a 304 response, which has no body`, async () => {
						configurableFetcherResponse = () =>
							new Response(null, { status: 304, headers: { 'content-encoding': 'gzip', etag: '"gzip-bytes"' } });

						const response = await requestFetcher({ 'accept-encoding': 'gzip', 'if-none-match': '"gzip-bytes"' });

						expect(response.status).toBe(304);
						expect(response.headers.get('content-encoding')).toBe('gzip');
						expect(response.headers.get('etag')).toBe('"gzip-bytes"');
					});

					it(`should keep the encoding headers of a HEAD response, which has no body`, async () => {
						configurableFetcherResponse = () =>
							new Response(null, {
								headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': '42' },
							});

						const response = await requestFetcher({ 'accept-encoding': 'gzip' }, { method: 'HEAD' });

						expect(response.status).toBe(200);
						expect(response.headers.get('content-encoding')).toBe('gzip');
						expect(response.headers.get('content-length')).toBe('42');
					});

					for (const coding of ['br', 'x-unknown']) {
						it(`should keep the encoding headers of a ${coding} response, which may still be encoded`, async () => {
							configurableFetcherResponse = () =>
								new Response(ENCODED_JSON, {
									headers: { 'content-type': 'application/json', 'content-encoding': coding },
								});

							const response = await requestFetcher({ 'accept-encoding': 'gzip' });

							expect(response.status).toBe(200);
							expect(response.headers.get('content-encoding')).toBe(coding);
							// an HTTP client may fail to decode the body itself
							await response.arrayBuffer().catch(() => {});
						});
					}
				});
			}

			it(`should pass through asset responses without a content-encoding unchanged`, async () => {
				mockFragmentFooResponse(
					'/_fragment/foo/plain.js',
					new Response('globalThis.plain = true;', {
						headers: { 'content-type': 'text/javascript', 'content-length': '24' },
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/plain.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-length')).toBe('24');
				expect(await jsResponse.text()).toBe('globalThis.plain = true;');
			});

			it(`should only ask a URL endpoint for content codings that fetch() decodes`, async () => {
				let fragmentAcceptEncoding: string | null = null;
				fetchMock.doMockIf('http://foo.test:1234/_fragment/foo/negotiated.js', (req) => {
					fragmentAcceptEncoding = req.headers.get('accept-encoding');
					return new Response('globalThis.negotiated = true;', { headers: { 'content-type': 'text/javascript' } });
				});

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/negotiated.js', {
						// what Chrome and Firefox send; undici in Node.js 22 doesn't decode zstd
						headers: { 'sec-fetch-dest': 'script', 'accept-encoding': 'gzip, deflate, br, zstd' },
					}),
				);

				expect(jsResponse.status).toBe(200);
				expect(fragmentAcceptEncoding).toBe('gzip, deflate, br');
			});

			it(`should keep the headers of a response in a coding that fetch() passes through still encoded`, async () => {
				const zstdBody = zlib.zstdCompressSync('globalThis.zstd = true;'.repeat(100));
				mockFragmentFooResponse(
					'/_fragment/foo/zstd.js',
					new Response(zstdBody, {
						headers: {
							'content-type': 'text/javascript',
							'content-encoding': 'zstd',
							'content-length': String(zstdBody.length),
						},
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/zstd.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-encoding')).toBe('zstd');
				expect(jsResponse.headers.get('content-length')).toBe(String(zstdBody.length));
			});

			it(`should keep the headers of a zstd response that starts with a skippable frame`, async () => {
				// a skippable frame (magic number 0x184D2A5?, little-endian) with a 4-byte payload, then a regular frame
				const skippableFrame = Buffer.from([0x5e, 0x2a, 0x4d, 0x18, 0x04, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04]);
				const zstdBody = Buffer.concat([skippableFrame, zlib.zstdCompressSync('globalThis.zstd = true;'.repeat(100))]);
				mockFragmentFooResponse(
					'/_fragment/foo/skippable-zstd.js',
					new Response(zstdBody, {
						headers: {
							'content-type': 'text/javascript',
							'content-encoding': 'zstd',
							'content-length': String(zstdBody.length),
						},
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/skippable-zstd.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-encoding')).toBe('zstd');
				expect(jsResponse.headers.get('content-length')).toBe(String(zstdBody.length));
				// the web middleware hands back the raw Response; an HTTP client decodes zstd itself from undici 7 (Node.js 24) on
				if (environment === 'web') {
					expect(Buffer.from(await jsResponse.arrayBuffer()).equals(zstdBody)).toBe(true);
				}
			});

			it(`should drop the headers of a zstd response that fetch() already decoded`, async () => {
				// undici in Node.js 24 decodes zstd even when the endpoint sent it without being asked to
				const script = 'globalThis.zstd = true;'.repeat(100);
				mockFragmentFooResponse(
					'/_fragment/foo/decoded-zstd.js',
					new Response(script, {
						headers: {
							'content-type': 'text/javascript',
							'content-encoding': 'zstd',
							'content-length': '40',
							etag: '"abc"',
						},
					}),
				);

				const jsResponse = await testRequest(
					new Request('http://localhost/_fragment/foo/decoded-zstd.js', { headers: { 'sec-fetch-dest': 'script' } }),
				);

				expect(jsResponse.status).toBe(200);
				expect(jsResponse.headers.get('content-encoding')).toBeNull();
				expect(jsResponse.headers.get('content-length')).toBeNull();
				expect(jsResponse.headers.get('etag')).toBe('W/"abc"');
				expect(await jsResponse.text()).toBe(script);
			});

			if (environment === 'web') {
				it(`should keep content-encoding on workerd, which re-encodes the outgoing body`, async () => {
					vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
					try {
						mockFragmentFooResponse(
							'/_fragment/foo/workerd.js',
							new Response('globalThis.workerd = true;', {
								headers: { 'content-type': 'text/javascript', 'content-encoding': 'br' },
							}),
						);

						const workerdGateway = new FragmentGateway();
						workerdGateway.registerFragment({
							fragmentId: 'fragmentFoo',
							routePatterns: ['/_fragment/foo/:_*'],
							endpoint: 'http://foo.test:1234',
						});
						const workerdMiddleware = getWebMiddleware(workerdGateway, { mode: 'production' });
						const jsResponse = await workerdMiddleware(
							new Request('http://localhost/_fragment/foo/workerd.js', { headers: { 'sec-fetch-dest': 'script' } }),
							() => Promise.reject(new Error('the app shell should not be called')),
						);

						expect(jsResponse.headers.get('content-encoding')).toBe('br');
					} finally {
						vi.unstubAllGlobals();
					}
				});
			}
		});

		describe(`endpoint functions`, () => {
			const APP_ORIGIN = 'http://app.test:1234';
			const URL_IN_APP = `${APP_ORIGIN}/endpoint-function/page?x=1&y=%20`;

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
				return new Request(new URL(pathname + search, APP_ORIGIN), request);
			}

			const forms: [string, typeof endpointFunction][] = [
				['a string', () => APP_ORIGIN],
				['a promise of a string', async () => APP_ORIGIN],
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
						expect(response.headers.get('x-web-fragment-id')).toBe('fragmentEndpointFunction');
						expect(requests.map(({ method, url }) => [method, url])).toEqual([['GET', URL_IN_APP]]);
						const { headers } = requests[0];
						expect(headers.get('x-from-client')).toBe('yes');
						expect(headers.get('x-fragment-mode')).toBe('embedded');
						expect(headers.get('x-forwarded-host')).toContain('localhost');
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

					it(`should decode a br response, and drop its stale headers`, async () => {
						const script = 'globalThis.compressed = true;'.repeat(50);
						let acceptEncoding: string | undefined;
						const app = http.createServer((req, res) => {
							acceptEncoding = req.headers['accept-encoding'] as string;
							const body = zlib.brotliCompressSync(script);
							res.writeHead(200, {
								'content-type': 'text/javascript',
								'content-encoding': 'br',
								'content-length': body.length,
								etag: '"br-bytes"',
							});
							res.end(body);
						});
						await new Promise<void>((resolve) => app.listen(0, resolve));
						try {
							// send the request to a real server, with the real fetch()
							const port = (app.address() as AddressInfo).port;
							mockApp((request) => fetch.unpatchedFetch(new Request(`http://localhost:${port}/`, request)));
							let receivedAcceptEncoding: string | null = null;
							endpointFunction = (request, init) => {
								receivedAcceptEncoding = request.headers.get('accept-encoding');
								// the gateway decodes the response, so what the function asks for doesn't apply
								request.headers.set('accept-encoding', 'zstd');
								return endpoint(request, init);
							};

							const response = await requestFragment({
								headers: { 'sec-fetch-dest': 'script', 'accept-encoding': 'gzip, br' },
							});

							expect(await response.text()).toBe(script);
							expect(response.headers.get('content-encoding')).toBeNull();
							expect(response.headers.get('content-length')).toBeNull();
							expect(response.headers.get('etag')).toBe('W/"br-bytes"');
							expect(receivedAcceptEncoding).toBe('gzip, br');
							expect(acceptEncoding).toBe('gzip, deflate, br');
						} finally {
							app.close();
						}
					});

					it(`should call onEndpointFetchError when the request fails`, async () => {
						mockApp(() => {
							throw new Error('the app is unavailable');
						});

						const response = await requestFragment();

						expect(response.status).toBe(503);
						expect(await response.text()).toBe('endpoint function fallback');
						expect(endpointFunctionError).toMatchObject({ message: 'the app is unavailable' });
					});

					// the Node.js middleware doesn't tell the web middleware that the client went away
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
							expect(fetchMock.mock.calls[0][1]).toEqual({ redirect: 'manual' });
						});
					}
				});
			}

			if (environment === 'web') {
				it(`should keep a path with repeated slashes on the returned origin`, async () => {
					const catchAllGateway = new FragmentGateway();
					catchAllGateway.registerFragment({
						fragmentId: 'catch-all',
						routePatterns: ['/:_(.*)'],
						endpoint: () => APP_ORIGIN,
					});
					const requests = mockApp();

					const response = await getWebMiddleware(catchAllGateway)(
						new Request('http://localhost//assets/app.js?v=1', { headers: { 'sec-fetch-dest': 'script' } }),
						() => Promise.reject(new Error('the app shell should not be called')),
					);

					expect(await response.text()).toBe('from the app');
					expect(requests[0].url).toBe(`${APP_ORIGIN}//assets/app.js?v=1`);
				});
			}

			it(`should send the url, method, headers and body of a Request`, async () => {
				endpointFunction = () =>
					new Request(`${APP_ORIGIN}/other/path?z=2`, {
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
				// the gateway decides about redirects, whatever the Request says
				expect(fetchMock.mock.calls[0][1]).toEqual({
					redirect: environment === 'service-worker' ? 'follow' : 'manual',
				});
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
						'Web Fragments: the endpoint function of fragment "fragmentEndpointFunction" returned a Request with ' +
							"redirect: 'error', but the gateway always passes redirects on to the browser. Remove the redirect option.",
					);
					expect(fetchMock).not.toHaveBeenCalled();
				}
			});

			it(`should add the gateway's headers, but not the visitor's, to a Request built from scratch`, async () => {
				endpointFunction = () => new Request(`${APP_ORIGIN}/`, { headers: { 'x-custom': 'custom' } });
				const requests = mockApp();

				await requestFragment({
					method: 'POST',
					headers: {
						cookie: 'session=1',
						authorization: 'Bearer visitor',
						'x-from-client': 'yes',
						'content-type': 'application/json',
					},
					body: '{"hello":"world"}',
				});

				expect(requests[0].method).toBe('GET');
				expect(Object.fromEntries(requests[0].headers)).toEqual({
					'accept-encoding': 'gzip, deflate, br',
					'accept-language': 'sk-SK',
					'sec-fetch-dest': 'empty',
					'x-color-mode': 'dark',
					'x-custom': 'custom',
					'x-forwarded-host': expect.stringMatching(/^localhost(:\d+)?$/),
					'x-forwarded-proto': 'http',
					'x-fragment-mode': 'embedded',
				});
			});

			it(`should keep a Request's own values of the gateway's headers`, async () => {
				endpointFunction = () =>
					new Request(`${APP_ORIGIN}/`, {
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
				['a string', () => APP_ORIGIN],
				['a Request', toApp],
				['a Request built from scratch', () => new Request(APP_ORIGIN)],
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
				const returned = new Request(`${APP_ORIGIN}/`, { headers: { 'accept-encoding': 'zstd' } });
				endpointFunction = () => returned;
				const requests = mockApp();

				await requestFragment();

				expect(Object.fromEntries(returned.headers)).toEqual({ 'accept-encoding': 'zstd' });
				expect(requests[0].headers.get('accept-encoding')).toBe('gzip, deflate, br');
			});

			it(`should let a function read the body of a clone`, async () => {
				endpointFunction = async (request) => {
					const { app } = await request.clone().json();
					return app === 'one' ? APP_ORIGIN : 'http://unexpected.test';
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
						`Web Fragments: the endpoint function of fragment "fragmentEndpointFunction" returned the string "${shown}", ` +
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
						'Web Fragments: the endpoint function of fragment "fragmentEndpointFunction" must return a string (the ' +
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
			const fragmentGateway = new FragmentGateway();

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentFoo',
				piercingClassNames: ['foo'],
				routePatterns: ['/foo/:_*', '/_fragment/foo/:_*'],
				endpoint: 'http://foo.test:1234',
				upstream: 'http://foo.test:1234',
				forwardFragmentHeaders: ['x-fragment-version', 'set-cookie'],
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentBar',
				piercingClassNames: ['bar'],
				routePatterns: ['/bar/:_*', '/_fragment/bar/:_*'],
				endpoint: 'http://bar.test:4321',
				upstream: 'http://bar.test:4321',
				// the x-web-fragment headers are reserved, so they aren't forwarded
				forwardFragmentHeaders: ['x-fragment-version', 'x-web-fragment', 'x-web-fragment-id', 'x-web-fragment-foo'],
				exportNamedIframes: true,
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
				fragmentId: 'fragmentBazFetcher',
				piercingClassNames: ['baz'],
				routePatterns: ['/baz/:_*', '/_fragment/baz/:_*'],
				endpoint: async function bazFetcher(request: Request) {
					return new Response(`baz fetcher response to (${request.method} ${new URL(request.url).pathname})`, {
						status: 200,
					});
				} as typeof fetch,
				iframeHeaders: {
					'Content-Security-Policy': "'default-src 'self'; img-src 'self' example.com'",
					'content-type': 'application/xhtml+xml',
					'custom-header-1': 'value-1',
					'custom-header-2': 'value-2',
				},
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentEncodedDocumentFetcher',
				piercingClassNames: ['encoded'],
				routePatterns: ['/encoded-html/:_*'],
				// like an app with compression middleware: /encoded-html/<codings>[/json] responds with a body in those
				// codings (comma separated, applied in order)
				endpoint: async function encodedHtmlFetcher(request: Request) {
					const [, , codingList, kind] = new URL(request.url).pathname.split('/');
					const codings = decodeURIComponent(codingList).split(',');
					const isJson = kind === 'json';
					if (codingList === 'stale') {
						return new Response(STALE_HEADERS_HTML, {
							headers: {
								'content-type': 'text/html',
								'content-encoding': 'gzip',
								'content-length': '7',
								etag: '"encoded-bytes"',
							},
						});
					}
					const body =
						codingList === 'x-unknown'
							? UNDECODABLE_BYTES
							: codingList === 'malformed'
								? MALFORMED_GZIP_BYTES
								: await encodeStacked(isJson ? ENCODED_JSON : ENCODED_HTML, codings);
					return new Response(body, {
						headers: {
							'content-type': isJson ? 'application/json' : 'text/html',
							'content-encoding': codingList === 'malformed' ? 'gzip' : codings.join(', '),
							etag: '"encoded-bytes"',
						},
					});
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentEncodedFallback',
				piercingClassNames: ['encoded-fallback'],
				routePatterns: ['/encoded-fallback/:_*'],
				endpoint: async function undecodableFetcher() {
					return new Response(UNDECODABLE_BYTES, {
						headers: { 'content-type': 'text/html', 'content-encoding': 'x-unknown' },
					});
				} as typeof fetch,
				onEndpointFetchError: async () => ({
					response: new Response(await encode(ENCODED_FALLBACK_HTML, 'gzip'), {
						headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
					}),
				}),
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentEncodingFetcher',
				routePatterns: ['/_fragment/encoding-fetcher/:_*'],
				// like an app with compression middleware: the body is still gzip-encoded
				endpoint: async function encodingFetcher() {
					return new Response(new Blob([ENCODED_FETCHER_BODY]).stream().pipeThrough(new CompressionStream('gzip')), {
						headers: { 'content-type': 'text/javascript', 'content-encoding': 'gzip' },
					});
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentConfigurableFetcher',
				routePatterns: ['/_fragment/configurable-fetcher/:_*'],
				endpoint: async function configurableFetcher(request: Request) {
					return configurableFetcherResponse(request);
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentEndpointFunction',
				routePatterns: ['/endpoint-function/:_*'],
				endpoint: (request, init) => endpointFunction(request, init),
				onEndpointFetchError: (_request, responseOrError) => {
					endpointFunctionError = responseOrError;
					return { response: new Response('endpoint function fallback', { status: 503 }) };
				},
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentFetchWrappingFetcher',
				routePatterns: ['/_fragment/fetch-wrapping-fetcher/:_*'],
				// like a fetcher that wraps fetch(): fetch() decoded the body, but kept the encoded payload's headers
				endpoint: async function fetchWrappingFetcher() {
					return new Response(ENCODED_FETCHER_BODY, {
						headers: {
							'content-type': 'text/javascript',
							'content-encoding': 'gzip',
							'content-length': '42',
							etag: '"gzip-bytes"',
						},
					});
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentEncodedHtmlFetcher',
				routePatterns: ['/encoded-page/:_*'],
				// like an app with compression middleware: the HTML is still gzip-encoded
				endpoint: async function encodedHtmlFetcher() {
					return new Response(
						new Blob([`<p>${ENCODED_FETCHER_HTML}</p>`]).stream().pipeThrough(new CompressionStream('gzip')),
						{ headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } },
					);
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentNegotiatedHtmlFetcher',
				routePatterns: ['/negotiated-page/:_*'],
				// like compression middleware: picks br when the request accepts it, which the gateway can't decode
				endpoint: async function negotiatedHtmlFetcher(request: Request) {
					const html = `<p>${ENCODED_FETCHER_HTML}</p>`;
					if (request.headers.get('accept-encoding')?.includes('br')) {
						return new Response(zlib.brotliCompressSync(html), {
							headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
						});
					}
					return new Response(new Blob([html]).stream().pipeThrough(new CompressionStream('gzip')), {
						headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
					});
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentDeflatedHtmlFetcher',
				routePatterns: ['/deflated-page/:_*'],
				endpoint: async function deflatedHtmlFetcher() {
					return new Response(
						new Blob([`<p>${ENCODED_FETCHER_HTML}</p>`]).stream().pipeThrough(new CompressionStream('deflate')),
						{ headers: { 'content-type': 'text/html', 'content-encoding': 'deflate', etag: '"abc"' } },
					);
				} as typeof fetch,
			});

			fragmentGateway.registerFragment({
				fragmentId: 'unpiercedFragment',
				piercing: false,
				piercingClassNames: [],
				routePatterns: ['/unpierced/:_*', '/_fragment/unpierced/:_*'],
				endpoint: 'http://unpierced.test:1234',
				upstream: 'http://unpierced.test:1234',
			});

			fragmentGateway.registerFragment({
				fragmentId: 'fragmentSearch',
				routePatterns: ['/search-page?fragment=search'],
				endpoint: 'http://search.test:1234',
			});

			fragmentGateway.registerFragment({
				fragmentId: 'dupeFragmentA',
				routePatterns: ['/dupe/'],
				endpoint: 'http://dupe-a.test:1234',
			});

			fragmentGateway.registerFragment({
				fragmentId: 'dupeFragmentB',
				routePatterns: ['/dupe/'],
				endpoint: 'http://dupe-b.test:1234',
			});

			switch (environment) {
				case 'web': {
					const webMiddleware = getWebMiddleware(fragmentGateway, {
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
						server.listen(() => {
							console.debug(`Server running at http://localhost:${server.address()!.port}`);
							resolve(void 0);
						});
					});

					await serverStarted;

					testRequest = async function nodeTestRequest(request: Request): Promise<Response> {
						const { pathname, search } = new URL(request.url);
						const newUrl = new URL(`${pathname}${search}`, `http://localhost:${server.address()!.port}`);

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
