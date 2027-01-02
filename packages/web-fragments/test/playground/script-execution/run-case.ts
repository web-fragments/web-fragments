import type { BrowserContext, Page } from '@playwright/test';
import type { Browser, ExpectedLog, FragmentMode, Mode, Origins, ScriptCase } from './types';

type Entry = { realm: 'top' | 'fragment' | 'child'; text: string };

declare global {
	interface Window {
		log(...values: unknown[]): void;
		__log?: Entry[];
		__loaded?: boolean;
	}
}

export type CaseResult = { log: string[]; errors: string[]; timedOut: boolean };

/** How long a page gets to load, before its log is taken as is. */
const LOAD_TIMEOUT = 2500;
const DEFAULT_SETTLE = 150;
/** An entry can also come after the page has loaded, or replace the ones before, so give a page that isn't there yet more time. */
const UNEXPECTED_LOG_SETTLE = 1000;

/**
 * Loads the page of a case, and returns what it logged.
 */
export async function runCase(
	page: Page,
	testCase: ScriptCase,
	mode: Mode,
	origin: string,
	expected: ExpectedLog = [],
): Promise<CaseResult> {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));

	// Runs in every frame before any of its scripts, so that the pages don't need a script of our own, which would change
	// what they test. All realms log to the same array.
	await page.addInitScript((mode) => {
		if (window === window.top) {
			window.__log = [];
			if (mode === 'standalone') {
				window.addEventListener('load', () => (window.__loaded = true));
			} else {
				document.addEventListener(
					'load',
					({ target }) => {
						if ((target as Element).localName === 'web-fragment') window.__loaded = true;
					},
					true,
				);
				// app shells replace a fragment that fails, so a page that works must not fire it
				document.addEventListener(
					'error',
					({ target }) => {
						if ((target as Element).localName === 'web-fragment') window.log('<web-fragment> fired an error event');
					},
					true,
				);
			}
		}
		const realm = window === window.top ? 'top' : window.name.startsWith('wf:') ? 'fragment' : 'child';
		const top = window.top!;
		window.log = (...values) => {
			top.__log!.push({ realm, text: values.map(String).join(' ') });
		};
	}, mode);

	await page.goto(`${origin}/script-execution/${testCase.id}/`, { waitUntil: 'commit' });

	const settle = testCase.settle ?? DEFAULT_SETTLE;
	const start = Date.now();
	let lastChange = start;
	let previous = '';
	let loaded = false;
	let entries: Entry[] = [];
	while (true) {
		// the page can be navigating or replaced at any time, for example when it reloads
		const state = await Promise.race([
			page.evaluate(() => ({ entries: window.__log ?? [], loaded: !!window.__loaded })).catch(() => undefined),
			// Firefox never answers once the page was replaced by the result of a javascript: URL
			new Promise<undefined>((resolve) => setTimeout(resolve, 2000, undefined)),
		]);
		if (state) {
			entries = state.entries;
			const current = JSON.stringify(entries);
			if (current !== previous || state.loaded !== loaded) lastChange = Date.now();
			previous = current;
			loaded = state.loaded;
		}
		const quietPeriod = isExpected(toLog(entries, mode), expected)
			? settle
			: Math.max(settle, testCase.maxDelay ?? UNEXPECTED_LOG_SETTLE);
		if (loaded && Date.now() - lastChange >= quietPeriod) break;
		if (!loaded && Date.now() - start > LOAD_TIMEOUT + settle) break;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}

	return { log: toLog(entries, mode), errors, timedOut: !loaded };
}

function toLog(entries: Entry[], mode: Mode): string[] {
	return entries.map(({ realm, text }) => {
		if (realm === 'child') return `child:${text}`;
		return realm === 'top' && mode !== 'standalone' ? `HOST:${text}` : text;
	});
}

/**
 * Runs a case in a fragment. If it doesn't log what's expected there, then it also runs on its own, to show whether the
 * browser itself still does.
 */
export async function runInFragment(
	context: BrowserContext,
	testCase: ScriptCase,
	mode: FragmentMode,
	origins: Origins,
	expected: ExpectedLog,
): Promise<{ fragment: string[]; standalone: string[] }> {
	const run = async (mode: Mode) => {
		const page = await context.newPage();
		const { log } = await runCase(page, testCase, mode, origins[mode], expected);
		return normalize(log, expected);
	};
	const fragment = await run(mode);
	return { fragment, standalone: isExpected(fragment, expected) ? fragment : await run('standalone') };
}

/** The log that the browser is expected to produce for the standalone page, or undefined if it lacks the feature. */
export function expectedIn(testCase: ScriptCase, browser: Browser): ExpectedLog | undefined {
	const isWebKitOnLinux = browser === 'webkit' && process.platform === 'linux';
	const native = (isWebKitOnLinux && testCase.native?.['webkit on linux']) || testCase.native?.[browser];
	const expected = native ?? testCase.expected;
	return expected === 'unsupported' ? undefined : expected;
}

/** Sorts the entries whose order the platform leaves open, so that logs can be compared. */
export function normalize(log: string[], expected: ExpectedLog): string[] {
	const result: string[] = [];
	let index = 0;
	for (const item of expected) {
		if (typeof item === 'string') {
			if (index < log.length) result.push(log[index++]);
		} else {
			result.push(...log.slice(index, index + item.length).sort());
			index += item.length;
		}
	}
	return [...result, ...log.slice(index)];
}

export function isExpected(log: string[], expected: ExpectedLog): boolean {
	return JSON.stringify(normalize(log, expected)) === JSON.stringify(flatten(expected));
}

export const flatten = (expected: ExpectedLog): string[] =>
	expected.flatMap((item) => (typeof item === 'string' ? item : [...item].sort()));
