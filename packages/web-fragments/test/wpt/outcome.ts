import type { PageResult } from './run.ts';

/**
 * Counts like a subtest: a page that finishes without Web Fragments has to finish with it too, even if all subtests that
 * it reported pass. It's only in an outcome if the page doesn't finish.
 */
export const pageFinishes = 'The page finishes without a timeout or an error';

/**
 * How a test does with Web Fragments, compared with the same test in the same browser without it. Only the subtests that
 * pass without Web Fragments count: the others say something about the browser, and nothing about us.
 */
export type Outcome = {
	/** How many subtests pass without Web Fragments. Includes `pageFinishes` if that's in `failed` or `flaky`. */
	of: number;
	/** The subtests that pass without Web Fragments but not with it, and why. */
	failed: [name: string, message: string][];
	/** The subtests that didn't do the same each time. */
	flaky: string[];
	/** The subtests that the browser itself doesn't pass, and `pageFinishes` if it can't be judged. */
	unsupported: string[];
	/** Those of them that the browser itself passes only sometimes. */
	unstable: string[];
	/** What the fragment left behind in the app shell each time. */
	leaks: string[];
	/** What it left behind only sometimes. */
	flakyLeaks: string[];
	/** Errors that the page didn't catch. */
	errors: string[];
	status: PageResult['status'];
	duration: number;
};

/** Compares the runs of a test with Web Fragments with its runs without it. There can be several of each. */
export function compareRuns(baseline: PageResult[], runs: PageResult[]): Outcome {
	const alwaysPasses = (name: string, results: PageResult[]) =>
		results.every(({ subtests }) => subtests.get(name)?.passed);
	const names = new Set(baseline.flatMap(({ subtests }) => [...subtests.keys()]));
	const unsupported = [...names].filter((name) => !alwaysPasses(name, baseline));
	const supported = [...names].filter((name) => alwaysPasses(name, baseline));

	const leaks = [...new Set(runs.flatMap((run) => run.leaks))].sort();
	const leaksEachTime = (leak: string) => runs.every((run) => run.leaks.includes(leak));

	const outcome: Outcome = {
		of: supported.length,
		failed: [],
		flaky: [],
		unsupported,
		unstable: unsupported.filter((name) => baseline.some(({ subtests }) => subtests.get(name)?.passed)),
		leaks: leaks.filter(leaksEachTime),
		flakyLeaks: leaks.filter((leak) => !leaksEachTime(leak)),
		errors: [...new Set(runs.flatMap(({ errors }) => errors))],
		status: runs.find(({ status }) => status !== 'ok')?.status ?? 'ok',
		duration: Math.max(...runs.map(({ duration }) => duration)),
	};
	for (const name of supported) {
		const failures = runs.filter(({ subtests }) => !subtests.get(name)?.passed);
		if (!failures.length) continue;
		if (failures.length < runs.length) outcome.flaky.push(name);
		else outcome.failed.push([name, failures[0].subtests.get(name)?.message ?? '']);
	}

	const unfinished = runs.filter(({ status }) => status !== 'ok');
	if (unfinished.length) {
		// If every subtest fails, the page has nothing left to lose.
		const isJudged = baseline.every(({ status }) => status === 'ok') && outcome.failed.length < outcome.of;
		if (!isJudged) outcome.unsupported.push(pageFinishes);
		else {
			outcome.of++;
			if (unfinished.length < runs.length) outcome.flaky.push(pageFinishes);
			else outcome.failed.push([pageFinishes, [unfinished[0].status, ...outcome.errors].join('\n')]);
		}
	}
	return outcome;
}
