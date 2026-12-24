import { causes, type Cause, type CauseId } from './causes.ts';
import type { KnownFailure, KnownFailures } from './known-failures.ts';

/**
 * How compatible fragments are with the web platform, in percent. `score`, `gap`, `wontFix` and `flaky` add up to 100.
 *
 * It's calculated like the score of Interop (https://wpt.fyi/interop): a test counts for the part of its subtests that
 * pass, and the score is the average of all tests. That way a test with thousands of subtests counts as much as any other.
 */
export type Score = {
	/** How many tests count. */
	tests: number;
	/** How many of them pass completely. */
	passing: number;
	score: number;
	/** What we lose to failures that we want to fix. */
	gap: number;
	/** What we lose to failures that we decided not to fix. */
	wontFix: number;
	/** What we lose to subtests that sometimes fail. */
	flaky: number;
	/** How many tests leave something behind in the app shell. This says something about isolation, and isn't in the score. */
	leaking: number;
	/** What we lose to each cause. */
	causes: Partial<Record<CauseId, { tests: number; loss: number }>>;
};

export function calculateScore(areas: KnownFailures[]): Score {
	const tests = areas.reduce((sum, area) => sum + area.tests, 0);
	const known = areas.flatMap((area) => Object.values(area.failures));
	const failures = known.filter(({ fails, flaky }) => fails || flaky);
	const percent = (count: number) => (tests ? (100 * count) / tests : 0);

	const result: Score = {
		tests,
		passing: tests - failures.length,
		score: 100,
		gap: 0,
		wontFix: 0,
		flaky: 0,
		leaking: known.filter(({ leaks }) => leaks).length,
		causes: {},
	};
	for (const failure of failures) {
		const share = (subtests: KnownFailure['flaky'] | number) =>
			percent(
				(subtests === 'all' ? failure.of : Array.isArray(subtests) ? subtests.length : (subtests ?? 0)) / failure.of,
			);
		for (const [id, subtests] of Object.entries(failure.fails ?? {}) as [CauseId, string[] | number | 'all'][]) {
			const loss = share(subtests);
			const cause = (result.causes[id] ??= { tests: 0, loss: 0 });
			cause.tests++;
			cause.loss += loss;
			result[(causes[id] as Cause).status === 'wont-fix' ? 'wontFix' : 'gap'] += loss;
		}
		result.flaky += share(failure.flaky);
	}
	result.score -= result.gap + result.wontFix + result.flaky;
	return result;
}
