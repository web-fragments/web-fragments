import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { causes, findCause, type CauseId } from './causes.ts';
import type { Outcome } from './outcome.ts';
import type { BrowserName } from './run.ts';
import type { Area } from './suite.ts';

/** How the tests are run. See the README. */
export const modes = ['pierced', 'fetched', 'host'] as const;
export type Mode = (typeof modes)[number];

/**
 * Some subtests of a test: their names, or how many they are if that's more than fits in a readable list, or `all` of
 * those that pass without Web Fragments.
 */
type Subtests = string[] | number | 'all';
const longestList = 20;

export type KnownFailure = {
	/** How many subtests pass without Web Fragments. */
	of: number;
	/** The subtests that fail with Web Fragments, by cause. */
	fails?: Partial<Record<CauseId, Subtests>>;
	/** The subtests that sometimes fail. They count as failing in the score, and can do either in a run. */
	flaky?: string[] | 'all';
	/** The page times out. The runner uses this to run more of these pages at once. */
	timesOut?: true;
	/** What the fragment leaves behind in the app shell. It doesn't count for the score. */
	leaks?: string[];
};

/** A file in `known-failures/`. */
export type KnownFailures = {
	/** How many tests count for the score: those with at least one subtest that passes without Web Fragments. */
	tests: number;
	/** The tests that don't pass completely. */
	failures: Record<string, KnownFailure>;
};

/**
 * Tests that say nothing about Web Fragments in a browser, and don't run. It's the file `known-failures/<browser>/skipped.json`.
 */
export type Skipped = {
	/** The browser itself passes none of their subtests. */
	unsupported: string[];
	/** The browser itself doesn't do the same each time. */
	unstable: string[];
};

const skippedFileOf = (browser: BrowserName) =>
	path.join(import.meta.dirname, 'known-failures', browser, 'skipped.json');

export function readSkipped(browser: BrowserName): Skipped {
	const file = skippedFileOf(browser);
	return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { unsupported: [], unstable: [] };
}

export function writeSkipped(browser: BrowserName, skipped: Skipped) {
	mkdirSync(path.dirname(skippedFileOf(browser)), { recursive: true });
	writeFileSync(skippedFileOf(browser), `${JSON.stringify(skipped, null, '\t')}\n`);
}

/** Returns which tests to skip from now on. */
export function updateSkipped(skipped: Skipped, outcomes: Map<string, Outcome>): Skipped {
	const unsupported = new Set(skipped.unsupported);
	const unstable = new Set(skipped.unstable);
	for (const [url, outcome] of outcomes) {
		if (outcome.unstable.length) unstable.add(url);
		if (outcome.of === 0 && !unstable.has(url)) unsupported.add(url);
		else unsupported.delete(url);
	}
	return { unsupported: [...unsupported].sort(), unstable: [...unstable].sort() };
}

const fileOf = (browser: BrowserName, mode: Mode, area: Area) =>
	path.join(import.meta.dirname, 'known-failures', browser, mode, `${area}.json`);

export function readKnownFailures(browser: BrowserName, mode: Mode, area: Area): KnownFailures {
	const file = fileOf(browser, mode, area);
	return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { tests: 0, failures: {} };
}

export function writeKnownFailures(browser: BrowserName, mode: Mode, area: Area, { tests, failures }: KnownFailures) {
	const file = fileOf(browser, mode, area);
	mkdirSync(path.dirname(file), { recursive: true });
	const sorted = Object.fromEntries(Object.entries(failures).sort(([a], [b]) => (a < b ? -1 : 1)));
	writeFileSync(file, `${JSON.stringify({ tests, failures: sorted }, null, '\t')}\n`);
}

/** Returns how an outcome differs from what's known about the test. Both lists are empty if it doesn't. */
export function findChanges(known: KnownFailure | undefined, outcome: Outcome) {
	const knownLeaks = known?.leaks ?? [];
	const newFailures = outcome.leaks.filter((leak) => !knownLeaks.includes(leak)).map((leak) => `leak: ${leak}`);
	const fixed = knownLeaks
		.filter((leak) => !outcome.leaks.includes(leak) && !outcome.flakyLeaks.includes(leak))
		.map((leak) => `leak: ${leak}`);
	// nothing to compare: the browser itself doesn't pass this test here
	if (outcome.of === 0) return { newFailures, fixed };

	const isFlaky = (name: string) =>
		known?.flaky === 'all' || known?.flaky?.includes(name) || outcome.flaky.includes(name);
	const failed = new Set(outcome.failed.map(([name]) => name).filter((name) => !isFlaky(name)));
	const groups = Object.values(known?.fails ?? {});

	if (groups.includes('all')) {
		const passing = outcome.of - outcome.failed.length - outcome.flaky.length;
		if (passing > 0 && known?.flaky !== 'all') fixed.push(`${passing} of ${outcome.of} subtests`);
		return { newFailures, fixed };
	}
	const listed = new Set(groups.filter((group) => Array.isArray(group)).flat());
	for (const name of listed) {
		if (!failed.has(name) && !isFlaky(name) && !outcome.unsupported.includes(name)) fixed.push(name);
	}
	const unlisted = [...failed].filter((name) => !listed.has(name));
	const counted = groups.filter((group) => typeof group === 'number').reduce((sum, count) => sum + count, 0);
	if (counted === 0) newFailures.push(...unlisted);
	else if (unlisted.length > counted) newFailures.push(`${unlisted.length} subtests, ${counted} of them known`);
	else if (unlisted.length < counted) fixed.push(`${counted - unlisted.length} of ${counted} subtests`);
	return { newFailures, fixed };
}

/**
 * Returns what to remember about a test after a run, or undefined if it has nothing to remember. A subtest keeps its
 * cause, so that causes can be corrected by hand, and stays flaky until somebody removes it from the list.
 */
export function updateKnownFailure(
	known: KnownFailure | undefined,
	outcome: Outcome,
	source: string,
): KnownFailure | undefined {
	const leaks = [
		...new Set([...outcome.leaks, ...outcome.flakyLeaks.filter((leak) => known?.leaks?.includes(leak))]),
	].sort();
	if (outcome.of === 0) return leaks.length ? { of: 0, leaks } : undefined;

	const passesSomewhere = (name: string) => !outcome.unsupported.includes(name);
	const allFlaky = known?.flaky === 'all' || (outcome.flaky.length > longestList && outcome.failed.length === 0);
	const flaky = new Set([
		...(Array.isArray(known?.flaky) ? known.flaky.filter(passesSomewhere) : []),
		...outcome.flaky,
	]);
	const failed = allFlaky ? [] : outcome.failed.filter(([name]) => !flaky.has(name));

	const knownGroups = Object.entries(known?.fails ?? {}) as [CauseId, Subtests][];
	const byCause = new Map<CauseId, string[]>();
	for (const [name, message] of failed) {
		const knownCause =
			knownGroups.find(([, group]) => Array.isArray(group) && group.includes(name))?.[0] ??
			(knownGroups.length === 1 ? knownGroups[0][0] : undefined);
		const cause =
			knownCause && knownCause !== 'uninvestigated' && Object.hasOwn(causes, knownCause)
				? knownCause
				: findCause(message, outcome, source);
		byCause.set(cause, [...(byCause.get(cause) ?? []), name]);
	}
	if (!failed.length && !flaky.size && !allFlaky && !leaks.length) return undefined;

	const fails = [...byCause]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([cause, names]): [CauseId, Subtests] => [
			cause,
			names.length === outcome.of ? 'all' : names.length > longestList ? names.length : names,
		]);
	return {
		of: outcome.of,
		...(fails.length && { fails: Object.fromEntries(fails) }),
		...((flaky.size || allFlaky) && { flaky: allFlaky || flaky.size === outcome.of ? 'all' : [...flaky].sort() }),
		...(outcome.status === 'timeout' && { timesOut: true }),
		...(leaks.length && { leaks }),
	};
}
