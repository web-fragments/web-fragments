// cspell:ignore Fhash Ffoo Fbar
import { type FragmentConfig, FragmentGateway } from './fragment-gateway';
import { urlPatternLoader } from './url-pattern';
import { describe, test, expect, beforeAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

// On Node.js 22, which has no URLPattern, load the polyfill the way the gateway middleware does.
beforeAll(() => urlPatternLoader.load());

describe('matchRequestToFragment()', () => {
	const fragmentGateway = new FragmentGateway();
	fragmentGateway.registerFragment({
		fragmentId: 'test.fragment-1',
		routes: {
			navigations: ['/foo/:_*', '/__shared?a=a&b=b', '/__shared?param=/:id/foo'],
			assets: ['/foo/:_*', '/foo-static/:_*', '/__shared?a=a&b=b', '/__shared?param=/:id/foo'],
		},
		endpoint: 'https://example-fragment.com',
	});
	fragmentGateway.registerFragment({
		fragmentId: 'test.fragment-2',
		routes: {
			navigations: ['/bar/:_*', '/__shared?param=/:id/bar'],
			assets: ['/bar/:_*', '/bar-static/:_*', '/__shared?param=/:id/bar'],
		},
		endpoint: 'https://example-fragment-bar.com',
	});

	test('should match fragment-1: /foo/bar', () => {
		const url = '/foo/bar';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-1');
	});

	test('should match fragment-1: /foo-static/app.js', () => {
		const url = '/foo-static/app.js';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-1');
	});

	test('should match fragment-1: /__shared?param=/hash123/foo', () => {
		const url = '/__shared?param=%2Fhash123%2Ffoo';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-1');
	});

	test('should match fragment-1: /__shared?param=/hash123/foo&extra_param=bar', () => {
		const url = '/__shared?param=%2Fhash123%2Ffoo';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-1');
	});

	test('should match fragment-1: /__shared?a=a&b=b', () => {
		const url = '/__shared?a=a&b=b';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-1');
	});

	test('should match fragment-2: /__shared?param=/hash123/bar', () => {
		const url = '/__shared?param=%2Fhash123%2Fbar';
		const fragment = fragmentGateway.matchRequestToFragment(url);
		expect(fragment?.fragmentId).toBe('test.fragment-2');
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
					fragmentId: 'test.f',
					routes: { navigations: [routePattern], assets: [routePattern] },
					endpoint: 'https://f.example',
				});
				expect(fragmentGateway.matchRequestToFragment(path)?.fragmentId).toBe(matches ? 'test.f' : undefined);
			});
		}
	}
});

describe('custom regular expressions in route patterns', () => {
	const register = (routePattern: string) => {
		const fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({
			fragmentId: 'test.f',
			routes: { navigations: [routePattern], assets: [routePattern] },
			endpoint: 'https://f.example',
		});
		return fragmentGateway;
	};

	const expectInvalid = (routePattern: string) => {
		let error: Error | undefined;
		try {
			register(routePattern);
		} catch (e) {
			error = e as Error;
		}
		expect(error?.message).toContain(
			`route pattern "${routePattern}" of fragment "test.f" needs a small change before it can be used`,
		);
		expect(error?.message).toContain(
			'like in `[^\\/]+`. See https://web-fragments.dev/documentation/gateway#route-patterns',
		);
		expect(error?.cause).toBeInstanceOf(TypeError);
	};

	test('that are escaped for the `v` flag work in all runtimes', () => {
		for (const routePattern of ['/:a([^\\/]+)', '/:a([a-z\\-]+)']) {
			const fragmentGateway = register(routePattern);
			expect(fragmentGateway.matchRequestToFragment('/x-y')?.fragmentId).toBe('test.f');
			expect(fragmentGateway.matchRequestToFragment('/x/y')).toBeNull();
		}
	});

	test('a pattern that can be slow to match is rejected with an actionable error', () => {
		expect(() => register('/:from-:to')).toThrow(
			'web-fragments: route pattern "/:from-:to" of fragment "test.f" needs a small change before it can be used: `:from` and `:to` share a path segment, so one of them needs a regular expression that excludes the text between them. Write it as `/:from([^\\/\\-]+)-:to` instead. See https://web-fragments.dev/documentation/gateway#route-patterns',
		);
	});

	test.each(['/:a([b-a])', '/:a(b**)', '/search?q=:a([b-a])'])(
		'%s is rejected with an actionable error',
		expectInvalid,
	);
});

describe('matchRequestToFragment() with a fragment id', () => {
	let fragmentGateway: FragmentGateway;

	beforeAll(() => {
		fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({
			fragmentId: 'test.fragment-a',
			routes: { navigations: ['/shared/:_*', '/a/:_*'], assets: ['/shared/:_*', '/a/:_*'] },
			endpoint: 'https://a.example.com',
		});
		fragmentGateway.registerFragment({
			fragmentId: 'test.fragment-b',
			routes: { navigations: ['/shared/:_*'], assets: ['/shared/:_*'] },
			endpoint: 'https://b.example.com',
		});
		fragmentGateway.registerFragment({
			fragmentId: 'test.fragment-c',
			routes: { navigations: ['/c/:_*'], assets: ['/c/:_*'] },
			endpoint: 'https://c.example.com',
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('should prefer the named fragment among the path matches', () => {
		expect(fragmentGateway.matchRequestToFragment('/shared/x')?.fragmentId).toBe('test.fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/shared/x', 'test.fragment-b')?.fragmentId).toBe('test.fragment-b');
	});

	test('should match a repeated request once, until another fragment is registered', () => {
		const testPattern = vi.spyOn(urlPatternLoader.get().prototype, 'test');
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.a',
			routes: { navigations: ['/x'], assets: ['/x'] },
			endpoint: 'https://a.example.com',
		});

		// the Node middleware matches a request, then the web middleware does too
		expect(gateway.matchRequestToFragment('/x', 'test.b')?.fragmentId).toBe('test.a');
		expect(gateway.matchRequestToFragment('/x', 'test.b')?.fragmentId).toBe('test.a');
		expect(testPattern).toHaveBeenCalledTimes(1);

		gateway.registerFragment({
			fragmentId: 'test.b',
			routes: { navigations: ['/x'], assets: ['/x'] },
			endpoint: 'https://b.example.com',
		});
		expect(gateway.matchRequestToFragment('/x', 'test.b')?.fragmentId).toBe('test.b');
		expect(gateway.matchRequestToFragment('/x')?.fragmentId).toBe('test.a');
		expect(gateway.matchRequestToFragment('/y')).toBeNull();
	});

	test('should not warn when the path matches the named fragment, a single other fragment, or none', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(fragmentGateway.matchRequestToFragment('/a/x', 'test.fragment-a')?.fragmentId).toBe('test.fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/c/x', 'test.fragment-a')?.fragmentId).toBe('test.fragment-c');
		expect(fragmentGateway.matchRequestToFragment('/c/x', 'test.unregistered')?.fragmentId).toBe('test.fragment-c');
		expect(fragmentGateway.matchRequestToFragment('/host/api', 'test.fragment-a')).toBeNull();

		expect(warn).not.toHaveBeenCalled();
	});

	test('should warn once when several fragments match the path and none is the named one', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect(fragmentGateway.matchRequestToFragment('/shared/x', 'test.fragment-c')?.fragmentId).toBe('test.fragment-a');
		expect(fragmentGateway.matchRequestToFragment('/shared/y', 'test.fragment-c')?.fragmentId).toBe('test.fragment-a');

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain(
			'a request for "/shared/x" names fragment "test.fragment-c" in its X-Web-Fragment-Id header, but the route' +
				' patterns of fragments "test.fragment-a", "test.fragment-b" match its path, and none of them has that id.' +
				` It's served by "test.fragment-a", the first one registered.`,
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
		gateway.registerFragment({
			fragmentId: 'test.a',
			routes: { navigations: ['/x'], assets: ['/x'] },
			endpoint: 'https://a.example.com',
		});
		gateway.registerFragment({
			fragmentId: 'test.b',
			routes: { navigations: ['/x'], assets: ['/x'] },
			endpoint: 'https://b.example.com',
		});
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
		fragmentGateway.registerFragment({
			fragmentId: 'test.f',
			routes: { navigations: ['/foo/:_*'], assets: ['/foo/:_*'] },
			endpoint: 'https://f.example',
		});
		expect(get).not.toHaveBeenCalled();

		expect(fragmentGateway.matchRequestToFragment('/foo/bar')?.fragmentId).toBe('test.f');
		expect(fragmentGateway.matchRequestToFragment('/bar')).toBeNull();
		expect(get).toHaveBeenCalledTimes(1);
	});

	test('are compiled once, including search param patterns', () => {
		vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(false);
		const get = vi.spyOn(urlPatternLoader, 'get');

		const fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({
			fragmentId: 'test.f',
			routes: { navigations: ['/search?q=:term'], assets: ['/search?q=:term'] },
			endpoint: 'https://f.example',
		});

		expect(fragmentGateway.matchRequestToFragment('/search?q=a')?.fragmentId).toBe('test.f');
		expect(fragmentGateway.matchRequestToFragment('/search?q=b')?.fragmentId).toBe('test.f');
		expect(fragmentGateway.matchRequestToFragment('/search')).toBeNull();
		expect(get).toHaveBeenCalledTimes(2);
	});

	test('throw an actionable error when first matched if they are invalid', () => {
		const isReady = vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(false);

		const fragmentGateway = new FragmentGateway();
		fragmentGateway.registerFragment({
			fragmentId: 'test.f',
			routes: { navigations: ['/:a([b-a])'] },
			endpoint: 'https://f.example',
		});
		isReady.mockRestore();

		expect(() => fragmentGateway.matchRequestToFragment('/x')).toThrow(
			'of fragment "test.f" needs a small change before it can be used',
		);
	});
});

describe('registerFragment() with an endpoint that is not an origin', () => {
	let warn: MockInstance<typeof console.warn>;

	beforeEach(() => {
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function register(endpoint: FragmentConfig['endpoint']) {
		new FragmentGateway().registerFragment({
			fragmentId: 'test.cart',
			routes: { navigations: ['/cart/:_*'], assets: ['/cart/:_*'] },
			endpoint,
		});
	}

	test.each([
		'https://shop.example.com',
		'https://shop.example.com/',
		'https://shop.example.com:8443',
		'HTTP://localhost:3000',
		'http://[::1]:3000',
		async () => new Response('ok'),
	])('accepts %s', (endpoint) => {
		register(endpoint);
		expect(warn).not.toHaveBeenCalled();
	});

	test('accepts endpoint functions that return a string, a Request or a Response, or a promise of one', () => {
		// checked by the compiler
		const fetchLike = async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response('ok');
		const endpoints: FragmentConfig['endpoint'][] = [
			fetch,
			fetchLike,
			() => 'https://shop.example.com',
			async () => 'https://shop.example.com',
			(request) => new Request('https://shop.example.com/apps/cart', request),
			async (request) => new Request('https://shop.example.com/apps/cart', request),
			() => new Response('ok'),
			async () => new Response('ok'),
			(request, init) => (request.method === 'GET' ? 'https://shop.example.com' : fetch(request, init)),
			// @ts-expect-error a URL is neither a string nor a Request
			() => new URL('https://shop.example.com'),
			// @ts-expect-error nothing to send or to answer with
			() => undefined,
		];
		endpoints.forEach(register);
		expect(warn).not.toHaveBeenCalled();
	});

	test('does not read an endpoint getter', () => {
		const endpoint = vi.fn(() => 'https://shop.example.com');
		new FragmentGateway().registerFragment({
			fragmentId: 'test.cart',
			routes: { navigations: ['/cart/:_*'], assets: ['/cart/:_*'] },
			get endpoint() {
				return endpoint();
			},
		});
		expect(endpoint).not.toHaveBeenCalled();
	});

	test.each([
		'https://shop.example.com/apps/cart/',
		'https://shop.example.com/?theme=dark',
		'https://shop.example.com#cart',
		'ftp://shop.example.com',
		'localhost:3000',
		'',
	])('warns about "%s"', (endpoint) => {
		register(endpoint);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain(
			`The endpoint of fragment "test.cart" must be an origin, such as "https://shop.example.com", but it's "${endpoint}".`,
		);
	});

	test('warns about an undefined endpoint', () => {
		// such as an environment variable that is not set
		register(undefined!);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain(
			'The endpoint of fragment "test.cart" must be an origin, such as "https://shop.example.com", but it\'s undefined.',
		);
	});

	test('hides everything up to the last "@"', () => {
		register('https://shop.example.com/@scope/cart');
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('but it\'s "https://***@scope/cart".');
	});

	test.each([
		'https://user:secret@shop.example.com',
		'https://user:sec/ret@shop.example.com',
		'https://user:sec@ret@shop.example.com',
		'user:secret@shop.example.com',
		' https://user:secret@shop.example.com',
		's3://user:secret@shop.example.com',
		'https://user:/secret@shop.example.com',
	])('warns about "%s" without printing the password', (endpoint) => {
		register(endpoint);
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('***@shop.example.com"');
		expect(warn.mock.calls[0][0]).not.toMatch(/user|sec|ret/);
	});
});

describe('nestedIframeLoadTimeout', () => {
	const register = (nestedIframeLoadTimeout: unknown) =>
		new FragmentGateway().registerFragment({
			fragmentId: 'test.reports',
			routes: { navigations: ['/reports/:_*'] },
			endpoint: 'https://reports.example.com',
			nestedIframeLoadTimeout: nestedIframeLoadTimeout as number,
		});

	test.each([undefined, 1, 30_000, Infinity])('can be %s', (value) => {
		expect(() => register(value)).not.toThrow();
	});

	test.each([0, -1, NaN, '10', null])("can't be %s", (value) => {
		expect(() => register(value)).toThrow(
			`Web Fragments: the nestedIframeLoadTimeout of fragment "test.reports" must be a positive number of milliseconds, or Infinity to always wait for its nested iframes, but it's ${value}.`,
		);
	});
});
