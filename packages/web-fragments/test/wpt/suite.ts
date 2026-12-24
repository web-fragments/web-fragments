import { hash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The web-platform-tests checkout, a git submodule. */
export const wptRoot = process.env.WPT_DIR ?? path.resolve(import.meta.dirname, '../../../../third_party/wpt');

/**
 * The tests we run, grouped by what they cover: each area is a list of directories in web-platform-tests.
 *
 * A directory belongs to the area that lists its closest parent, so `dom/events` is in `events` and the rest of `dom`
 * in `dom`. Every area can run on its own: `pnpm wpt scripts`.
 */
export const areas = {
	dom: ['dom', 'domxpath', 'webidl'],
	events: ['dom/events', 'uievents', 'focus'],
	scripts: [
		'dom/nodes/insertion-removing-steps',
		'html/semantics/scripting-1',
		'html/webappapis/dynamic-markup-insertion',
		'html/webappapis/microtask-queuing',
		'html/webappapis/scripting',
		'trusted-types',
	],
	'web-components': ['custom-elements', 'shadow-dom'],
	parsing: ['domparsing', 'html/syntax'],
	html: ['html/dom', 'html/webappapis', 'webstorage'],
	navigation: ['html/browsers', 'navigation-api'],
	iframes: ['html/semantics/embedded-content/the-iframe-element'],
	selection: ['selection'],
	css: ['css/cssom', 'intersection-observer', 'resize-observer'],
} as const;

export type Area = keyof typeof areas;
export const areaNames = Object.keys(areas) as Area[];

/** Directories that the tests above load files from. They're checked out too, but have no tests that we run. */
export const supportDirectories = [
	'common',
	'css/css-view-transitions',
	'css/support',
	'fonts',
	'fullscreen',
	'images',
	'interfaces',
	'mutation-observer',
	'preload',
	'resources',
	'service-workers/service-worker/resources',
	'wai-aria/scripts',
];

const directories = areaNames.flatMap((area) => areas[area].map((directory) => ({ area, directory })));

/** Returns the area that a test belongs to. */
export function areaOf(testPath: string): Area | undefined {
	return directories
		.filter(({ directory }) => testPath.startsWith(`/${directory}/`))
		.sort((a, b) => b.directory.length - a.directory.length)[0]?.area;
}

/** Why a test isn't part of the suite. */
export type LeftOut = 'tentative' | 'manual' | 'worker' | 'server' | 'input' | 'xml';

export type Test = {
	/** The path and query of the test, such as `/dom/nodes/Node-appendChild.html`. */
	url: string;
	area: Area;
	/** Whether the test asks for more time than others. */
	isLong: boolean;
};

/** Returns why the runner can't run a test file, or undefined if it can. */
function leftOutBecause(file: string, source: string): LeftOut | undefined {
	// the standard doesn't include the tested feature yet
	if (/tentative/.test(file)) return 'tentative';
	if (/-manual\./.test(file)) return 'manual';
	if (file.endsWith('.any.js') && /^\/\/ META: global=(?!.*window)/m.test(source)) return 'worker';
	// needs what only the server of web-platform-tests does: templates, Python handlers and several origins
	if (/\.sub\./.test(file) || /\.py\b|\.sub\.|get-host-info/.test(source)) return 'server';
	// needs real clicks and key presses, which `testdriver.js` asks the runner for
	if (/testdriver|test_driver/.test(source)) return 'input';
	// a fragment is always HTML
	if (/\.(xhtml|svg)$/.test(file)) return 'xml';
	return undefined;
}

/** Finds the tests of web-platform-tests that are in our areas, and counts those that are left out. */
export function findTests() {
	if (!existsSync(path.join(wptRoot, 'resources/testharness.js'))) {
		throw new Error(`There's no web-platform-tests checkout in ${wptRoot}. Run \`pnpm wpt setup\` first.`);
	}
	const tests: Test[] = [];
	const leftOut: Partial<Record<LeftOut, number>> = {};

	const visit = (directory: string) => {
		for (const entry of readdirSync(path.join(wptRoot, directory), { withFileTypes: true })) {
			const file = `${directory}/${entry.name}`;
			if (entry.isDirectory()) {
				if (!/^(resources|support|tools|crashtests)$/.test(entry.name)) visit(file);
				continue;
			}
			if (!/\.(html?|xhtml|svg|window\.js|any\.js)$/.test(entry.name) || /-ref\./.test(entry.name)) continue;
			const source = readFileSync(path.join(wptRoot, file), 'utf8');
			const isScript = file.endsWith('.js');
			// without testharness.js, it's a helper page or a test that compares screenshots
			if (!isScript && !/testharness\.js/.test(source)) continue;

			const reason = leftOutBecause(file, source);
			if (reason) {
				leftOut[reason] = (leftOut[reason] ?? 0) + 1;
				continue;
			}
			const url = `/${isScript ? file.replace(/\.js$/, '.html') : file}`;
			// a test can ask to run several times, with a different query each time
			const variants = [
				...source.matchAll(
					isScript ? /^\/\/ META: variant=(.*)$/gm : /<meta\s+name=["']?variant["']?\s+content=["']([^"']*)["']/g,
				),
			].map(([, variant]) => variant.trim());
			const isLong = /<meta\s+name=["']?timeout["']?\s+content=["']?long|^\/\/ META: timeout=long/m.test(source);
			for (const variant of variants.length ? variants : ['']) {
				tests.push({ url: url + variant, area: areaOf(url)!, isLong });
			}
		}
	};
	const top = directories.map(({ directory }) => directory);
	for (const directory of top) {
		if (!top.some((other) => directory.startsWith(`${other}/`))) visit(directory);
	}
	tests.sort((a, b) => (a.url < b.url ? -1 : 1));
	return { tests, leftOut };
}

/**
 * Selects the tests to run from what's passed on the command line: names of areas, directories, and tests. Directories
 * and tests can be written like in web-platform-tests (`dom/nodes`) or as they're on disk (`third_party/wpt/dom/nodes`).
 */
export function selectTests(tests: Test[], selection: string[]): Test[] {
	if (!selection.length) return tests;
	const matchers = selection.map((item) => {
		if (Object.hasOwn(areas, item)) return { item, matches: (test: Test) => test.area === item };
		const prefix = `/${item.replace(/^.*third_party\/wpt\//, '').replace(/^\/|\/$/g, '')}`;
		return {
			item,
			matches: ({ url }: Test) =>
				url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`) || url === `${prefix}.html`,
		};
	});
	for (const { item, matches } of matchers) {
		if (!tests.some(matches)) {
			throw new Error(`"${item}" is not an area (${areaNames.join(', ')}), nor a test or directory that we run.`);
		}
	}
	return tests.filter((test) => matchers.some(({ matches }) => matches(test)));
}

/**
 * Returns one of several parts of the tests, such as `1/4`. Hashes spread the slow tests evenly. And a test is always in
 * the same part, so that CI can reuse the stored results of a part.
 */
export function takeShard(tests: Test[], shard: string): Test[] {
	const [index, count] = shard.split('/').map(Number);
	if (!(index >= 1 && index <= count)) throw new Error(`"${shard}" isn't a shard, such as 1/4.`);
	return tests.filter(({ url }) => Number.parseInt(hash('sha1', url).slice(0, 8), 16) % count === index - 1);
}
