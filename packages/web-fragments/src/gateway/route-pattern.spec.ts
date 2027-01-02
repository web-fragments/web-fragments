import { match } from 'path-to-regexp';
import { URLPattern as URLPatternPolyfill } from 'urlpattern-polyfill/urlpattern';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { FragmentGateway } from './fragment-gateway';
import { getLiteralPrefix, toComparablePathname, assertSafePattern } from './route-pattern';
import { urlPatternLoader, type URLPatternConstructor } from './url-pattern';

// On Node.js 22, which has no URLPattern, load the polyfill the way the gateway middleware does.
beforeAll(() => urlPatternLoader.load());

const nativeURLPattern = (globalThis as { URLPattern?: URLPatternConstructor }).URLPattern;
const implementations: [string, URLPatternConstructor][] = [
	['polyfill', URLPatternPolyfill as unknown as URLPatternConstructor],
];
if (nativeURLPattern) implementations.push(['native', nativeURLPattern]);

/** Compiles a route pattern with the gateway, so that the tests cover everything that happens to patterns and paths. */
function compile(URLPattern: URLPatternConstructor, pattern: string) {
	const get = vi.spyOn(urlPatternLoader, 'get').mockReturnValue(URLPattern);
	const isReady = vi.spyOn(urlPatternLoader, 'isReady').mockReturnValue(true);
	const gateway = new FragmentGateway();
	gateway.registerFragment({ fragmentId: 'test.f', routes: { navigations: [pattern] }, endpoint: 'https://f.example' });
	get.mockRestore();
	isReady.mockRestore();
	return (pathname: string) => gateway.matchRequestToFragment(pathname) !== null;
}

/** All strings of up to `length` pieces. */
function combine(pieces: string[], length: number): string[] {
	if (!length) return [''];
	const shorter = combine(pieces, length - 1);
	return [...new Set([...shorter, ...shorter.flatMap((start) => pieces.map((piece) => start + piece))])];
}

describe('assertSafePattern()', () => {
	test.each([
		...['/', '/foo', '/foo/:_*', '/:_*', '(.*)', '/foo/*', '/:a/foo/:b', '/:a/:_*', '/foo-:a', '/:a.js', ':term'],
		...['/:a{/:b}*', '/{:a}-foo', '/foo{/bar}*', '/\\:a-\\:b', '/:a{/x}:b'],
		...['/:id(\\d+)-:slug', '/:id(\\w*)-:slug', '/:a-:b(\\d+)', '/:a([^\\/\\-]+)-:b([a-z-]+)', '/:a(\\d+)-:b(\\d+)'],
	])('allows %s', (pattern) => {
		expect(() => assertSafePattern(pattern)).not.toThrow();
	});

	// the pattern in the error, which has to be allowed itself
	test.each([
		['/:from-:to', '/:from([^\\/\\-]+)-:to'],
		['/:name.:ext', '/:name([^\\/.]+).:ext'],
		['/:a~:b', '/:a([^\\/~]+)~:b'],
		['/:a\\+:b', '/:a([^\\/+]+)\\+:b'],
		['/:from-to-:to', '/:from([^\\/\\-]+)-to-:to'],
		['/:a{-:b}', '/:a([^\\/\\-]+){-:b}'],
		['/:a-:b.:c', '/:a([^\\/\\-]+)-:b([^\\/.]+).:c'],
		['/:a-:b(\\d+)-:c', '/:a([^\\/\\-]+)-:b(\\d+)-:c'],
		['/:a-:b/:c-:d', '/:a([^\\/\\-]+)-:b/:c([^\\/\\-]+)-:d'],
		['/(.*)-:b', '/(.*)-:b([^\\/\\-]+)'],
		['/:a-(.*)', '/:a([^\\/\\-]+)-(.*)'],
		['/:id/to/:id', '/:id/to/:id2'],
		['/:a/:a/:a2', '/:a/:a3/:a2'],
		['/:a-:a', '/:a([^\\/\\-]+)-:a2'],
		['/:a$', '/:a\\$'],
		['/:aé', '/:a\\é'],
	])('rejects %s and suggests %s', (pattern, fix) => {
		expect(() => assertSafePattern(pattern)).toThrow(`. Write it as \`${fix}\` instead`);
		expect(() => assertSafePattern(fix)).not.toThrow();
	});

	const repeated = 'only whole path segments without a regular expression can be repeated';
	const several = 'only one part can match several path segments';
	const shared = 'share a path segment';
	const adjacent = 'there must be text between';
	test.each([
		['/:a([a-z-]+)-:b', shared],
		['/:a-:b([a-z-]+)', shared],
		['/:a(.+)-:b(.+)', shared],
		['/:a:b(\\d+)', adjacent],
		['/:a{/x}*:b', adjacent],
		['/:a{/:b/x}*:c', adjacent],
		['/foo:a*', repeated],
		['/{-:b}*', repeated],
		['/{:a-}*b', repeated],
		['/*+', repeated],
		['/(.*)*', repeated],
		['/:a(a+)*', repeated],
		['{/:a(a+)}*', repeated],
		['/*-*', several],
		['/:_*/foo/:_*', several],
		['/:a+/:b*', several],
		['/(.*)/foo/(.*)', several],
		['{/a}*/:b*', several],
		['/foo/.:a', 'just dots'],
	])('rejects %s', (pattern, message) => {
		expect(() => assertSafePattern(pattern)).toThrow(message);
	});
});

describe('getLiteralPrefix()', () => {
	test.each([
		['/foo', '/foo'],
		['/Foo/:id', '/foo'],
		['/foo/:_*', '/foo'],
		['/foo/bar-:id', '/foo/bar-'],
		['/foo{/bar}*/x', '/foo'],
		['/foo.*', '/foo.'],
		['/é/:id', ''],
		['/a/../b', ''],
		['/\\:a', ''],
		['/:a', ''],
		['{/foo}+', ''],
		['(.*)', ''],
	])('of %s is %s', (pattern, expected) => {
		expect(getLiteralPrefix(pattern)).toBe(expected);
	});
});

describe('toComparablePathname()', () => {
	test.each([
		['/Foo/app.js', '/foo/app.js'],
		['/%C3%A9', '/%c3%a9'],
		['/a/../foo', undefined],
		['/a/%2E%2e/foo', undefined],
		['/é', undefined],
		['//a/foo', undefined],
		['foo', undefined],
		['http://', undefined],
	])('of %s is %s', (pathname, expected) => {
		expect(toComparablePathname(pathname)).toBe(expected);
	});

	test('keeps the prefix check from rejecting paths that are not normalized', () => {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.f',
			routes: { navigations: ['/foo/:id'] },
			endpoint: 'https://f.example',
		});
		for (const path of ['/a/../foo/b', '/a/%2e%2e/foo/b', '/./foo/b', '/FOO/b']) {
			expect(gateway.matchRequestToFragment(path)?.fragmentId, path).toBe('test.f');
		}
	});
});

// path-to-regexp 6.3.0 doesn't let a value contain the text before it in the path segment, such as `b-` in `/a-b-` for
// `/:a-:b`. 6.2.2, which web-fragments used to bundle, does, and so does URLPattern.
const hasSeparatorTwice = (path: string) => /-.*-|\..*\./.test(path);

describe.each(implementations)('patterns with the %s URLPattern', (_, URLPattern) => {
	const paths = [
		...combine(['/', 'a', 'b', '-', '.', 'foo'], 5),
		...combine(['/', 'a', '1', '~', ',', '@', '-to-'], 4),
		...combine(['/', 'foo', 'BAR', 'x', '%C3%A9', '$', '+'], 4),
		...['/a/foo/b', '/a/b/foo/a/b', '/foo/foo/foo'],
	]
		// requests only have paths that are normalized
		.filter((path) => path.startsWith('/') && new URL(`http://localhost${path}`).pathname === path);

	test.each([
		...['/', '/foo', '/foo/', '/FOO', '/foo/a', '/:a', '/:a/', '/:a/:b', '/:a/foo', '/foo/:a/b', '/a.b', '/foo-a'],
		...['/:_*', '/:a+', '/foo/:_*', '/foo/:_+', '/:a/:_*', '/foo/:_*/b', '/:a-foo', '/foo-:a', '/(.*)'],
		...['/foo{/:a}*', '/foo{/a}*/b', '/foo/(.*)', '/:a(\\d+)', '/:a-:b(\\d+)', '/:a(foo|a)', '/(a|b)-(a|b)'],
		...['/:a([^\\/]+)', '/:a(\\d+)-:b', '/\\:a', '/\\{a\\}'],
	])('%s matches the same paths as path-to-regexp 6.3.0', (pattern) => {
		const matches = compile(URLPattern, pattern);
		const matchesBefore = match(pattern);
		const isMatchedBefore = (path: string) => Boolean(matchesBefore(path));
		const isOnlyGuarded = (path: string) => !isMatchedBefore(path) && hasSeparatorTwice(path);
		expect(paths.filter((path) => matches(path) !== isMatchedBefore(path) && !isOnlyGuarded(path))).toEqual([]);
	});

	test.each([
		...['/:a', '/:_*', '/foo/:_*', '/:a/:b/:c', '(.*)', '/:a/foo/:_*/x', '/foo-:a', '/:a.js', '/foo{/-}*/x'],
		...['/:a([^\\/\\-]+)-:b', '/:a([^\\/\\-]+)-:b([^\\/\\-]+)-:c', '/:a([^\\/.]+).:b/:c', '/:a(\\d+)-to-:b'],
	])('%s matches long paths quickly', (pattern) => {
		const matches = compile(URLPattern, pattern);
		const separators = ['-', '.', '~', ',', '@', '-to-', '%', '%C3%A9', '-a', '.a', '1-', 'a'];
		for (const separator of separators) {
			for (const end of ['/a/a/a', '', '%']) {
				const path = `/1${separator.repeat(16_000 / separator.length)}${end}`;
				const start = performance.now();
				matches(path);
				// `/:a-:b`, which isn't allowed, would take over 50 ms
				expect(performance.now() - start, `${separator}…${end}`).toBeLessThan(50);
			}
		}
	});

	// the table in docs/src/pages/documentation/gateway.md#route-patterns
	describe('documented replacements', () => {
		const startsWithSeparator = (path: string) => /^\/(-|\.)/.test(path);
		const hasEmptySegment = (path: string) => path.includes('//');
		const none = () => false;

		test.each<[string, string[], (path: string) => boolean]>([
			['/:from-:to', ['/:from([^\\/\\-]+)-:to'], startsWithSeparator],
			['/:name.:ext', ['/:name([^\\/.]+).:ext'], startsWithSeparator],
			['/:_*/foo/:_*', ['/foo/:_*', '/:path(.+\\/foo|.+\\/foo\\/.+)'], hasEmptySegment],
			['/(.*)/foo/(.*)', ['/(.*\\/foo\\/.*)'], none],
			['/:a+/:b*', ['/:a+'], none],
			['/:id/foo/:id', ['/:id/foo/:id2'], none],
			['/foo{-:id}*', ['/foo', '/foo-:id'], none],
			['/:a(foo|bar)*', ['/', '/:a(foo|bar)'], (path) => path.split('/').length > 2],
			['/.:name', ['/:name(\\.[^\\/]+)'], none],
			['/:a$', ['/:a\\$'], none],
			['/:a([^/]+)', ['/:a([^\\/]+)'], none],
			['/:a([a-z-]+)', ['/:a([a-z\\-]+)'], none],
		])('%s can be replaced with %j', (pattern, replacements, isDocumentedDifference) => {
			const matchers = replacements.map((replacement) => compile(URLPattern, replacement));
			const matchesBefore = match(pattern);
			const isMatchedBefore = (path: string) => Boolean(matchesBefore(path));
			const isOnlyGuarded = (path: string) => !isMatchedBefore(path) && hasSeparatorTwice(path);
			const isMatched = (path: string) => matchers.some((matches) => matches(path));

			expect(paths.some(isMatched)).toBe(true);
			expect(
				paths.filter(
					(path) => isMatched(path) !== isMatchedBefore(path) && !isDocumentedDifference(path) && !isOnlyGuarded(path),
				),
			).toEqual([]);

			for (const text of ['-', '.', 'a', '/foo', 'foo/', '/', 'a-', '$']) {
				const path = `/${text.repeat(16_000 / text.length)}/@`;
				const start = performance.now();
				isMatched(path);
				expect(performance.now() - start, text).toBeLessThan(50);
			}
		});
	});

	test.each([
		['a', 'a#b', false],
		['a', 'a?b', false],
		['a b', 'a b', true],
		['é', 'é', true],
		['a%23b', 'a#b', true],
		[':term', 'a b', true],
		[':term', 'a/b', false],
		['(.*)', 'a/b', true],
		['(a|b)', 'b', true],
		['([\\w%25]%2B)', 'ab', true],
	])('a search param pattern %s is matched with the value %s: %s', (pattern, value, expected) => {
		const matches = compile(URLPattern, `/search?q=${pattern}`);
		expect(matches(`/search?q=${encodeURIComponent(value)}`)).toBe(expected);
		expect(Boolean(match(new URLSearchParams(`q=${pattern}`).get('q')!)(value))).toBe(expected);
	});
});
