import { createRequire } from 'node:module';
import type { Browser, BrowserType } from '@playwright/test';
import {
	describeUntouchedPage,
	findLeaks,
	summarizeLeaks,
	watchHostPageScript,
	watchHostScripts,
} from './host-page.ts';
import { resultPrefix, timeouts } from './server.ts';
import type { Test } from './suite.ts';

// a named import doesn't work: @playwright/test is a CommonJS package
const playwright: typeof import('@playwright/test') = createRequire(import.meta.url)('@playwright/test');

export const browsers = ['chromium', 'firefox', 'webkit'] as const;
export type BrowserName = (typeof browsers)[number];

/** What a page reported. A page that fails to report anything has no subtests. */
export type PageResult = {
	/** `timeout` when the page took too long, `crash` when it crashed the browser. */
	status: 'ok' | 'error' | 'timeout' | 'crash';
	subtests: Map<string, { passed: boolean; message: string }>;
	/** What the fragment left behind in the app shell, see `watchHostPage`. */
	leaks: string[];
	/** Errors that the page didn't catch, which often explain why it reported nothing. */
	errors: string[];
	/** How long the page took, in milliseconds. */
	duration: number;
};

export type RunOptions = {
	browser: BrowserName;
	/** The server that the tests are loaded from. */
	origin: string;
	/** How many pages are open at the same time. With more than one per CPU core, tests aren't faster but less stable. */
	workers: number;
	/**
	 * Whether a test is known to time out. Such a page waits most of the time, so these run next to the other tests, and
	 * more of them at once.
	 */
	timesOut?: (test: Test) => boolean;
	/** Runs in every page before its own scripts. */
	initScript?: string;
	/** Whether the tests are fragments, and the page that contains them must not change. */
	watchHostPage?: boolean;
};

/** Loads each test in a page of its own, and returns what the pages reported. */
export async function runTests(tests: Test[], options: RunOptions): Promise<Map<string, PageResult>> {
	const results = new Map<string, PageResult>();
	const untouchedPage = options.watchHostPage ? await loadUntouchedPage(options) : undefined;

	const work = async (queue: Test[]) => {
		// Each worker has its own browser, so that a test that crashes the browser takes no other test down.
		let browser: Browser | undefined;
		for (let test = queue.shift(); test; test = queue.shift()) {
			let result: PageResult | undefined;
			while (!result) {
				if (!browser?.isConnected()) browser = await launch(playwright[options.browser]);
				result = await runPage(browser, test, options, untouchedPage);
			}
			results.set(test.url, result);
		}
		await browser?.close();
	};
	const runAll = (queue: Test[], workers: number) =>
		Array.from({ length: Math.min(workers, queue.length) }, () => work(queue));
	const timesOut = options.timesOut ?? (() => false);
	await Promise.all([
		...runAll(
			tests.filter((test) => !timesOut(test)),
			options.workers,
		),
		...runAll(tests.filter(timesOut), options.workers * 4),
	]);
	return new Map([...results].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function launch(browserType: BrowserType) {
	return browserType.launch({
		// Pages that nobody looks at get slower timers. All of ours are in the background of each other.
		args:
			browserType.name() === 'chromium'
				? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding']
				: [],
	});
}

/** Describes the app shell without a fragment, to compare the pages with. */
async function loadUntouchedPage({ browser: browserName, origin, initScript }: RunOptions) {
	const browser = await launch(playwright[browserName]);
	try {
		const context = await browser.newContext();
		if (initScript) await context.addInitScript(initScript);
		await context.addInitScript(watchHostPageScript);
		const page = await context.newPage();
		// any file that doesn't start Web Fragments will do
		await page.goto(`${origin}/__host/main.js`);
		return await describeUntouchedPage(page);
	} finally {
		await browser.close();
	}
}

/** Returns undefined when the browser can't open a page, because the previous test crashed it. */
async function runPage(
	browser: Browser,
	{ url, isLong }: Test,
	{ origin, initScript }: RunOptions,
	untouchedPage: string | undefined,
): Promise<PageResult | undefined> {
	const start = performance.now();
	// The servers use a different port each time, and some tests have their url in the names of their subtests.
	const withoutPort = (text: string) => text.replaceAll(`:${new URL(origin).port}`, ':PORT');
	const errors: string[] = [];
	const reported = Promise.withResolvers<PageResult>();
	const finish = (status: PageResult['status'], subtests: PageResult['subtests'] = new Map()) =>
		reported.resolve({ status, subtests, leaks: [], errors, duration: Math.round(performance.now() - start) });

	// The page ends itself when it takes too long, unless it doesn't get that far. The runner gives it some more time.
	const deadline = setTimeout(() => finish('timeout'), (isLong ? timeouts.long : timeouts.normal) + 2_000);
	browser.once('disconnected', () => finish('crash'));

	const context = await browser.newContext().catch(() => undefined);
	try {
		if (initScript) await context?.addInitScript(initScript).catch(() => {});
		if (untouchedPage) await context?.addInitScript(watchHostPageScript).catch(() => {});
		const page = await context?.newPage().catch(() => undefined);
		if (!page) {
			await browser.close();
			return undefined;
		}
		const isChromium = browser.browserType().name() === 'chromium';
		const findHostScripts = untouchedPage && isChromium ? await watchHostScripts(page, origin) : undefined;
		page.on('crash', () => finish('crash'));
		page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
		page.on('pageerror', (error) => {
			if (errors.length < 3) errors.push(withoutPort(String(error.message ?? error)).slice(0, 300));
		});
		page.on('console', (message) => {
			const text = message.text();
			if (!text.startsWith(resultPrefix)) return;
			const report: { url: string; status: number; subtests: [string, number, string][] } = JSON.parse(
				text.slice(resultPrefix.length),
			);
			if (report.url !== url) return;
			const subtests: PageResult['subtests'] = new Map();
			for (const [reportedName, status, subtestMessage] of report.subtests) {
				let name = withoutPort(reportedName);
				for (let count = 2; subtests.has(name); count++) name = `${withoutPort(reportedName)} (${count})`;
				subtests.set(name, { passed: status === 0, message: withoutPort(subtestMessage) });
			}
			// see `TestsStatus` in testharness.js
			finish(report.status === 0 ? 'ok' : report.status === 2 ? 'timeout' : 'error', subtests);
		});
		// tests can navigate or close the page before it's loaded
		await page.goto(origin + url, { waitUntil: 'commit', timeout: timeouts.normal }).catch(() => {});
		const result = await reported.promise;
		// some tests navigate to a page of another origin, which has nothing to do with the app shell
		if (untouchedPage && result.status !== 'crash' && page.url().startsWith(origin)) {
			// a page that navigated away or hangs can't tell
			const timeout = new Promise<string[]>((resolve) => setTimeout(resolve, 3_000, []));
			const leaks = await Promise.race([findLeaks(page, untouchedPage).catch(() => []), timeout]);
			result.leaks = summarizeLeaks([...leaks, ...(findHostScripts?.(url) ?? [])].map(withoutPort));
		}
		return result;
	} finally {
		clearTimeout(deadline);
		// closing can hang when a script of the page never ends
		const closed = context?.close().catch(() => {});
		await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3_000).unref())]);
	}
}
