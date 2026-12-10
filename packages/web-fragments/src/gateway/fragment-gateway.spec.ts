import { FragmentGateway } from './fragment-gateway';
import { urlPatternLoader } from './url-pattern';
import { describe, test, expect, beforeAll, afterEach, vi } from 'vitest';

// On Node.js 22, which has no URLPattern, load the polyfill the way the gateway middleware does.
beforeAll(() => urlPatternLoader.load());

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

describe('matchRequestToFragment() route pattern syntax', () => {
	// Pins down how route patterns match request paths: named parameters, zero-or-more (`*`) and one-or-more (`+`)
	// modifiers, custom regular expressions, an optional trailing slash, case-insensitivity and
	// search params. The first `?` starts the search part of a route pattern, so the `?` modifier can't be used.
	const cases: [string, Record<string, boolean>][] = [
		[
			'/foo/:_*',
			{
				'/foo': true,
				'/foo/': true,
				'/FOO/x': true,
				'/foo/a/b': true,
				'/foo/a/b/': true,
				'/foobar': false,
				'/x/foo': false,
			},
		],
		['/foo', { '/foo': true, '/foo/': true, '/FOO': true, '/foo/x': false, '/foobar': false }],
		['/foo/', { '/foo': false, '/foo/': true }],
		['/:id/foo', { '/x/foo': true, '/x/foo/': true, '/foo': false, '/x/y/foo': false }],
		['/a/(.*)', { '/a/b': true, '/a/': true, '/a': false }],
		['/u/:id(\\d+)', { '/u/12': true, '/u/ab': false }],
		['/x/:rest+', { '/x': false, '/x/r': true, '/x/r/s': true }],
		['/foo-:bar', { '/foo-baz': true, '/foo-': false }],
		['/search?q=:term', { '/search?q=a': true, '/search?q=a&page=2': true, '/search': false, '/search?page=2': false }],
	];

	for (const [routePattern, paths] of cases) {
		for (const [path, matches] of Object.entries(paths)) {
			test(`${routePattern} ${matches ? 'matches' : "doesn't match"} ${path}`, () => {
				const fragmentGateway = new FragmentGateway();
				fragmentGateway.registerFragment({
					fragmentId: 'f',
					routePatterns: [routePattern],
					endpoint: 'https://f.example',
				});
				expect(fragmentGateway.matchRequestToFragment(path)?.fragmentId).toBe(matches ? 'f' : undefined);
			});
		}
	}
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

describe('route patterns before URLPattern is available', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('are compiled when first matched, not when the fragment is registered', () => {
		vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(false);
		const get = vi.spyOn(urlPatternLoader, 'get');

		const fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({ fragmentId: 'f', routePatterns: ['/foo/:_*'], endpoint: 'https://f.example' });
		expect(get).not.toHaveBeenCalled();

		expect(fragmentGateway.matchRequestToFragment('/foo/bar')?.fragmentId).toBe('f');
		expect(fragmentGateway.matchRequestToFragment('/bar')).toBeNull();
		expect(get).toHaveBeenCalledTimes(1);
	});
});
