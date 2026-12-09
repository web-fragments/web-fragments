import { FragmentGateway } from './fragment-gateway';
import { describe, test, expect, beforeAll, afterEach, vi } from 'vitest';

describe('matchRequestToFragment()', () => {
	const fragmentGateway = new FragmentGateway();
	fragmentGateway.registerFragment({
		fragmentId: 'fragment-1',
		routePatterns: ['/foo/:_*', '/_fragments/foo/:_*', '/__shared?a=a&b=b', '/__shared?param=/:id/foo'],
		endpoint: 'https://example-fragment.com',
	});
	fragmentGateway.registerFragment({
		fragmentId: 'fragment-2',
		routePatterns: ['/bar/:_*', '/_fragments/bar/:_*', '/__shared?param=/:id/bar'],
		endpoint: 'https://example-fragment-bar.com',
	});

	test('should match fragment-1: /foo/bar', () => {
		const url = '/foo/bar';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-1');
	});

	test('should match fragment-1: /_fragments/foo/app.js', () => {
		const url = '/_fragments/foo/app.js';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-1');
	});

	test('should match fragment-1: /__shared?param=/hash123/foo', () => {
		const url = '/__shared?param=%2Fhash123%2Ffoo';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-1');
	});

	test('should match fragment-1: /__shared?param=/hash123/foo&extra_param=bar', () => {
		const url = '/__shared?param=%2Fhash123%2Ffoo';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-1');
	});

	test('should match fragment-1: /__shared?a=a&b=b', () => {
		const url = '/__shared?a=a&b=b';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-1');
	});

	test('should match fragment-2: /__shared?param=/hash123/bar', () => {
		const url = '/__shared?param=%2Fhash123%2Fbar';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('fragment-2');
	});

	test('should fail to match any fragment: /baz', () => {
		const url = '/baz';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment).not.toBeTruthy();
	});

	test('should fail to match any fragment: /__shared', () => {
		const url = '/__shared';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment).not.toBeTruthy();
	});

	test('should fail to match any fragment: /__shared?a=a', () => {
		const url = '/__shared?a=a';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment).not.toBeTruthy();
	});
});

describe('matchRequestToFragment() with a fragment id', () => {
	let fragmentGateway: FragmentGateway;

	beforeAll(() => {
		fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({
			fragmentId: 'fragment-a',
			routePatterns: ['/shared/:_*', '/a/:_*'],
			endpoint: 'https://a.example.com',
		});
		fragmentGateway.registerFragment({
			fragmentId: 'fragment-b',
			routePatterns: ['/shared/:_*'],
			endpoint: 'https://b.example.com',
		});
		fragmentGateway.registerFragment({
			fragmentId: 'fragment-c',
			routePatterns: ['/c/:_*'],
			endpoint: 'https://c.example.com',
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('should prefer the named fragment among the path matches', () => {
		expect(fragmentGateway.matchRequestToFragment('/shared/x')?.fragmentId).toBe('fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/shared/x', 'fragment-b')?.fragmentId).toBe('fragment-b');
	});

	test('should not warn when the path matches the named fragment, a single other fragment, or none', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(fragmentGateway.matchRequestToFragment('/a/x', 'fragment-a')?.fragmentId).toBe('fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/c/x', 'fragment-a')?.fragmentId).toBe('fragment-c');
		expect(fragmentGateway.matchRequestToFragment('/c/x', 'unregistered')?.fragmentId).toBe('fragment-c');
		expect(fragmentGateway.matchRequestToFragment('/host/api', 'fragment-a')).toBeNull();

		expect(warn).not.toHaveBeenCalled();
	});

	test('should warn once when several fragments match the path and none is the named one', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(fragmentGateway.matchRequestToFragment('/shared/x', 'fragment-c')?.fragmentId).toBe('fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/shared/y', 'fragment-c')?.fragmentId).toBe('fragment-a');

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain(
			'a request for "/shared/x" names fragment "fragment-c" in its X-Web-Fragment-Id header, but the route' +
				' patterns of fragments "fragment-a", "fragment-b" match its path, and none of them has that id.' +
				` It's served by "fragment-a", the first one registered.`,
		);
	});

	test('should quote and truncate the fragment id in the warning', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		fragmentGateway.matchRequestToFragment('/shared/x', `evil\n${'x'.repeat(200)}`);

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain(`names fragment "evil\\n${'x'.repeat(95)}…" in its`);
	});

	test('should stop warning after 100 distinct warnings', () => {
		const gateway = new FragmentGateway();
		gateway.registerFragment({ fragmentId: 'a', routePatterns: ['/x'], endpoint: 'https://a.example.com' });
		gateway.registerFragment({ fragmentId: 'b', routePatterns: ['/x'], endpoint: 'https://b.example.com' });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		for (let i = 0; i < 150; i++) gateway.matchRequestToFragment('/x', `unknown-${i}`);

		// 100 warnings, plus one saying that further ones are suppressed
		expect(warn).toHaveBeenCalledTimes(101);
		expect(warn.mock.calls[100][0]).toContain('logged 100 routing warnings, further ones are suppressed.');
	});
});
