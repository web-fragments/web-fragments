import { afterEach, describe, expect, test, vi } from 'vitest';
import { identifyRequestType, isReframedIframeRequest, removeReframedIframeMarker } from './request-type';
import * as elementsMarker from '../elements/reframed/utils/reframed-iframe-url';

function request(headers: Record<string, string> = {}, destination?: RequestDestination) {
	const request = new Request('http://localhost/foo', { headers });
	if (destination !== undefined) Object.defineProperty(request, 'destination', { value: destination });
	return request;
}

describe('identifyRequestType()', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test.each([
		[{ 'sec-fetch-dest': 'document' }, 'navigation'],
		[{ 'sec-fetch-dest': 'iframe' }, 'iframe'],
		[{ 'sec-fetch-dest': 'empty', 'x-fragment-mode': 'embedded' }, 'soft-navigation'],
		[{ 'sec-fetch-dest': 'empty' }, 'data'],
		[{ 'sec-fetch-dest': 'empty', 'x-web-fragment-id': 'foo' }, 'data'],
		[{ 'sec-fetch-dest': 'script' }, 'asset'],
		[{ 'sec-fetch-dest': 'image' }, 'asset'],
		[{}, 'asset'],
	])('should identify a request with headers %o as %s', (headers, expectedType) => {
		expect(identifyRequestType(request(headers))).toBe(expectedType);
	});

	describe('without Sec-Fetch-Dest, as on a plain http: origin or in Safari before 16.4', () => {
		const html = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
		test.each([
			['GET', { accept: html }, 'navigation'],
			['HEAD', { accept: 'TEXT/HTML' }, 'navigation'],
			['GET', { accept: 'text/html; charset=utf-8' }, 'navigation'],
			['POST', { accept: html }, 'asset'],
			['GET', { accept: 'application/json' }, 'asset'],
			['GET', { accept: 'application/xhtml+xml' }, 'asset'],
			['GET', { accept: '*/*' }, 'asset'],
			['GET', {}, 'asset'],
			['GET', { accept: html, 'x-fragment-mode': 'embedded' }, 'soft-navigation'],
			['GET', { accept: html, 'x-web-fragment-id': 'com.example.cart' }, 'data'],
			['POST', { 'x-web-fragment-id': 'com.example.cart' }, 'data'],
		] as const)('should identify a %s request with headers %o as %s', (method, headers, expectedType) => {
			expect(identifyRequestType(new Request('http://localhost/foo', { method, headers }))).toBe(expectedType);
		});

		test.each([
			['/foo?__wf=reframed', 'iframe'],
			['/foo?a=1&__wf=reframed', 'iframe'],
			['/foo?__wf=other', 'navigation'],
		])("should identify a page load of %s by reframed's marker as %s", (url, expectedType) => {
			const request = new Request(`http://localhost${url}`, { headers: { accept: 'text/html' } });
			expect(identifyRequestType(request)).toBe(expectedType);
		});
	});

	test('should ignore the request destination outside of a Service Worker', () => {
		expect(identifyRequestType(request({}, ''))).toBe('asset');
		expect(identifyRequestType(request({}, 'document'))).toBe('asset');
	});

	describe('in a Service Worker', () => {
		function stubServiceWorkerGlobalScope({ registration = true } = {}) {
			vi.stubGlobal(
				'ServiceWorkerGlobalScope',
				class {
					static [Symbol.hasInstance](instance: unknown) {
						return instance === globalThis;
					}
				},
			);
			if (registration) vi.stubGlobal('registration', {});
		}

		test.each([
			['document', {}, 'navigation'],
			['iframe', {}, 'iframe'],
			['', { 'x-fragment-mode': 'embedded' }, 'soft-navigation'],
			['', {}, 'data'],
			['script', {}, 'asset'],
		] as const)(
			'should identify a request with destination "%s" and headers %o as %s',
			(destination, headers, type) => {
				stubServiceWorkerGlobalScope();
				expect(identifyRequestType(request(headers, destination))).toBe(type);
			},
		);

		test('should ignore the request destination in Cloudflare Workers, whose global has no registration', () => {
			stubServiceWorkerGlobalScope({ registration: false });
			expect(identifyRequestType(request({}, 'document'))).toBe('asset');
		});

		test('should prefer the Sec-Fetch-Dest header when present', () => {
			stubServiceWorkerGlobalScope();
			expect(identifyRequestType(request({ 'sec-fetch-dest': 'document' }, ''))).toBe('navigation');
		});
	});
});

describe('isReframedIframeRequest()', () => {
	test.each([
		['iframe', '?__wf=reframed', true],
		['iframe', '?a=1&__wf=reframed&b=2', true],
		['iframe', '', false],
		['iframe', '?a=1', false],
		['iframe', '?__wf=other', false],
		['iframe', '?x__wf=reframed', false],
		['navigation', '?__wf=reframed', false],
		['data', '?__wf=reframed', false],
	] as const)('should tell %s request with query %o apart (%s)', (requestType, search, expected) => {
		expect(isReframedIframeRequest(requestType, search)).toBe(expected);
	});

	test('should use the same marker as reframed', () => {
		expect(elementsMarker.REFRAMED_IFRAME_PARAM).toBe('__wf');
		expect(elementsMarker.REFRAMED_IFRAME_PARAM_VALUE).toBe('reframed');
	});
});

describe('removeReframedIframeMarker()', () => {
	test.each([
		['', ''],
		['?__wf=reframed', ''],
		['?a=1&__wf=reframed', '?a=1'],
		['?__wf=reframed&a=1', '?a=1'],
		['?a=b%20c&__wf=reframed&d=e+f', '?a=b%20c&d=e+f'],
		['?a=1', '?a=1'],
	])('should turn %o into %o', (search, expected) => {
		expect(removeReframedIframeMarker(search)).toBe(expected);
	});
});
