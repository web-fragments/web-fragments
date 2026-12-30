import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { BrowserName, PageResult } from './run.ts';
import { wptRoot } from './suite.ts';

/** The names of the subtests of each test. */
type Subtests = Record<string, string[]>;

/**
 * Returns a hash of everything that the results on a normal page depend on. It throws if the tests have local changes,
 * because somebody is probably working on them.
 */
export function getFingerprint(browser: BrowserName): string {
	const git = (...args: string[]) => execFileSync('git', args, { cwd: wptRoot, encoding: 'utf8' }).trim();
	if (git('status', '--porcelain', '--untracked-files=all')) throw new Error(`${wptRoot} has local changes.`);
	const { version } = createRequire(import.meta.url)('@playwright/test/package.json');
	const runner = ['baseline.ts', 'pipes.ts', 'run.ts', 'server.ts', 'suite.ts'].map((file) =>
		readFileSync(path.join(import.meta.dirname, file), 'utf8'),
	);
	const parts = [browser, version, process.platform, process.arch, git('rev-parse', 'HEAD'), runner];
	return hash('sha256', JSON.stringify(parts)).slice(0, 16);
}

/**
 * Opens the stored results of the tests on a normal page. They only change with the tests, the browser and the runner, so
 * the runner doesn't run the tests there each time. That saves about a quarter of the time.
 *
 * Only tests that pass completely are stored. A stored result can then never hide a failure: when a test does something
 * new with Web Fragments, it runs again on a normal page too, which shows if the browser doesn't always pass it.
 *
 * Anything that goes wrong here only means that nothing is stored.
 */
export function openBaseline(browser: BrowserName) {
	const file = path.join(import.meta.dirname, `node_modules/.wpt-baseline/${browser}.json`);
	let fingerprint: string | undefined;
	let stored: Subtests = {};
	try {
		fingerprint = getFingerprint(browser);
		if (existsSync(file)) {
			const content: { fingerprint: string; subtests: Subtests } = JSON.parse(readFileSync(file, 'utf8'));
			if (content.fingerprint === fingerprint) stored = content.subtests;
		}
	} catch (error) {
		console.log(`Not using stored results: ${(error as Error).message}`);
	}

	return {
		results: new Map(Object.entries(stored).map(([url, names]) => [url, toResult(names)])),

		/** Adds results to the stored ones. */
		store: (results: Map<string, PageResult[]>) => {
			try {
				// the results belong to what was there when the run started
				if (!fingerprint || fingerprint !== getFingerprint(browser)) return;
				const content = JSON.stringify({ fingerprint, subtests: addResults(stored, results) });
				mkdirSync(path.dirname(file), { recursive: true });
				// another run in the same checkout can read the file at any time
				const temporaryFile = `${file}.${process.pid}`;
				writeFileSync(temporaryFile, content);
				renameSync(temporaryFile, file);
			} catch (error) {
				console.log(`The results on a normal page aren't stored: ${(error as Error).message}`);
			}
		},
	};
}

const toResult = (names: string[]): PageResult => ({
	status: 'ok',
	subtests: new Map(names.map((name) => [name, { passed: true, message: '' }])),
	leaks: [],
	errors: [],
	duration: 0,
});

/** Adds the tests that passed completely, with the same subtests each time, and removes those that didn't. */
export function addResults(stored: Subtests, results: Map<string, PageResult[]>): Subtests {
	const subtests = { ...stored };
	for (const [url, runs] of results) {
		if (!runs.length) continue;
		const passed = runs.every(
			({ status, subtests }) =>
				status === 'ok' && subtests.size > 0 && [...subtests.values()].every(({ passed }) => passed),
		);
		const [names, ...others] = runs.map(({ subtests }) => [...subtests.keys()]);
		if (passed && others.every((other) => other.join('\n') === names.join('\n'))) subtests[url] = names;
		else delete subtests[url];
	}
	return subtests;
}
