import { afterEach, describe, expect, test, vi } from 'vitest';
import { identifyRequestType } from './request-type';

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
