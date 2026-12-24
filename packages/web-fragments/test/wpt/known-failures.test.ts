import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChanges, updateKnownFailure, updateSkipped, type KnownFailure } from './known-failures.ts';
import { compareRuns, type Outcome } from './outcome.ts';
import type { PageResult } from './run.ts';
import { calculateScore } from './score.ts';
import { areaOf, selectTests } from './suite.ts';

const page = (subtests: Record<string, boolean>, status: PageResult['status'] = 'ok'): PageResult => ({
	status,
	subtests: new Map(Object.entries(subtests).map(([name, passed]) => [name, { passed, message: passed ? '' : 'no' }])),
	leaks: [],
	errors: [],
	duration: 1,
});
const names = (count: number) => Array.from({ length: count }, (_, index) => `subtest ${index}`);
const outcome = (changes: Partial<Outcome>): Outcome => ({
	of: 3,
	failed: [],
	flaky: [],
	unsupported: [],
	unstable: [],
	leaks: [],
	flakyLeaks: [],
	errors: [],
	status: 'ok',
	duration: 1,
	...changes,
});
const failing = (...failed: string[]) => failed.map((name): [string, string] => [name, '']);

describe('compareRuns', () => {
	test('only counts what passes without Web Fragments', () => {
		const result = compareRuns([page({ a: true, b: false, c: true })], [page({ a: true, b: false, c: false })]);
		assert.equal(result.of, 2);
		assert.deepEqual(result.failed, [['c', 'no']]);
		assert.deepEqual(result.unsupported, ['b']);
	});

	test('counts subtests that never ran as failures', () => {
		assert.deepEqual(compareRuns([page({ a: true, b: true })], [page({ a: true })]).failed, [['b', '']]);
		assert.equal(compareRuns([page({ a: true, b: true })], [page({}, 'timeout')]).failed.length, 2);
	});

	test('tells flaky subtests from failures', () => {
		const result = compareRuns(
			[page({ a: true, b: true, c: true }), page({ a: true, b: true, c: false })],
			[page({ a: false, b: false, c: false }), page({ a: false, b: true, c: false })],
		);
		assert.deepEqual(result.failed, [['a', 'no']]);
		assert.deepEqual(result.flaky, ['b']);
		assert.deepEqual(result.unsupported, ['c'], 'the browser itself does not always pass this one');
		assert.deepEqual(result.unstable, ['c']);
	});
});

describe('findChanges', () => {
	const known: KnownFailure = { of: 3, fails: { uninvestigated: ['a'] } };
	const none = { newFailures: [], fixed: [] };

	test('accepts what is known', () => {
		assert.deepEqual(findChanges(undefined, outcome({})), none);
		assert.deepEqual(findChanges(known, outcome({ failed: failing('a') })), none);
		assert.deepEqual(
			findChanges({ of: 3, fails: { uninvestigated: 'all' } }, outcome({ failed: failing('a', 'b', 'c') })),
			none,
		);
	});

	test('reports a new failure', () => {
		assert.deepEqual(findChanges(undefined, outcome({ failed: failing('a') })).newFailures, ['a']);
		assert.deepEqual(findChanges(known, outcome({ failed: failing('a', 'b') })).newFailures, ['b']);
	});

	test('reports a failure that is fixed', () => {
		assert.deepEqual(findChanges(known, outcome({})).fixed, ['a']);
		assert.deepEqual(
			findChanges({ of: 3, fails: { uninvestigated: 'all' } }, outcome({ failed: failing('a') })).fixed,
			['2 of 3 subtests'],
		);
	});

	test('compares the number of failures when their names are not listed', () => {
		const counted: KnownFailure = { of: 100, fails: { uninvestigated: 30 } };
		const run = (count: number) => findChanges(counted, outcome({ of: 100, failed: failing(...names(count)) }));
		assert.deepEqual(run(30), none);
		assert.deepEqual(run(31).newFailures, ['31 subtests, 30 of them known']);
		assert.deepEqual(run(28).fixed, ['2 of 30 subtests']);
	});

	test('accepts both results of a flaky subtest', () => {
		const flaky: KnownFailure = { of: 3, flaky: ['a'] };
		assert.deepEqual(findChanges(flaky, outcome({ failed: failing('a') })), none);
		assert.deepEqual(findChanges(flaky, outcome({})), none);
		assert.deepEqual(findChanges(undefined, outcome({ flaky: ['a'] })), none, 'it did not fail each time');
	});

	test('ignores what the browser itself does not pass', () => {
		assert.deepEqual(findChanges(known, outcome({ of: 2, unsupported: ['a'] })), none);
		assert.deepEqual(findChanges(known, outcome({ of: 0 })), none);
	});
});

test('skips tests that the browser itself does not pass, or not always', () => {
	const skipped = updateSkipped(
		{ unsupported: ['/a.html', '/b.html'], unstable: ['/c.html'] },
		new Map([
			['/a.html', outcome({})],
			['/c.html', outcome({ of: 0 })],
			['/d.html', outcome({ of: 0 })],
			['/e.html', outcome({ of: 0, unstable: ['x'] })],
		]),
	);
	assert.deepEqual(skipped, { unsupported: ['/b.html', '/d.html'], unstable: ['/c.html', '/e.html'] });
});

describe('leaks', () => {
	const leaking = (...leaks: string[]) => ({ ...page({ a: true }), leaks });

	test('tells what a fragment always leaves behind from what it sometimes does', () => {
		const result = compareRuns([page({ a: true })], [leaking('global: x', 'global: y'), leaking('global: x')]);
		assert.deepEqual(result.leaks, ['global: x']);
		assert.deepEqual(result.flakyLeaks, ['global: y']);
	});

	test('reports new leaks and those that are fixed', () => {
		const known: KnownFailure = { of: 3, leaks: ['global: x'] };
		assert.deepEqual(findChanges(undefined, outcome({ leaks: ['global: x'] })).newFailures, ['leak: global: x']);
		assert.deepEqual(findChanges(known, outcome({})).fixed, ['leak: global: x']);
		assert.deepEqual(findChanges(known, outcome({ flakyLeaks: ['global: x'] })).fixed, []);
	});

	test('remembers leaks of tests that pass, or that the browser itself does not pass', () => {
		const leaks = ['global: x'];
		assert.deepEqual(updateKnownFailure(undefined, outcome({ leaks }), ''), { of: 3, leaks });
		assert.deepEqual(updateKnownFailure(undefined, outcome({ of: 0, leaks }), ''), { of: 0, leaks });
	});

	test('do not count for the score', () => {
		const score = calculateScore([{ tests: 1, failures: { '/a.html': { of: 3, leaks: ['global: x'] } } }]);
		assert.equal(score.score, 100);
		assert.equal(score.passing, 1);
		assert.equal(score.leaking, 1);
	});
});

describe('updateKnownFailure', () => {
	test('forgets a test that passes', () => {
		assert.equal(updateKnownFailure({ of: 3, fails: { uninvestigated: ['a'] } }, outcome({}), ''), undefined);
		assert.equal(updateKnownFailure(undefined, outcome({ of: 0 }), ''), undefined);
	});

	test('lists a few subtests, and counts many', () => {
		const update = (of: number, count: number) =>
			updateKnownFailure(undefined, outcome({ of, failed: failing(...names(count)) }), '')?.fails;
		assert.deepEqual(update(3, 2), { uninvestigated: names(2) });
		assert.deepEqual(update(3, 3), { uninvestigated: 'all' });
		assert.deepEqual(update(100, 21), { uninvestigated: 21 });
	});

	test('keeps flaky subtests, also when they pass this time', () => {
		assert.deepEqual(updateKnownFailure({ of: 3, flaky: ['a'] }, outcome({ flaky: ['b'] }), ''), {
			of: 3,
			flaky: ['a', 'b'],
		});
	});

	test('what it returns is no change for the next run', () => {
		for (const next of [
			outcome({ failed: failing('a', 'b'), flaky: ['c'] }),
			outcome({ failed: failing('a', 'b', 'c') }),
			outcome({ of: 90, failed: failing(...names(40)), flaky: ['x'] }),
			outcome({ of: 90, flaky: names(40) }),
		]) {
			assert.deepEqual(findChanges(updateKnownFailure(undefined, next, ''), next), { newFailures: [], fixed: [] });
		}
	});
});

test('the score is the average of the tests, and its parts add up to 100', () => {
	const score = calculateScore([
		{ tests: 3, failures: { '/a.html': { of: 4, fails: { uninvestigated: ['a'] }, flaky: ['b'] } } },
		{ tests: 1, failures: { '/b.html': { of: 5000, fails: { uninvestigated: 'all' } } } },
	]);
	assert.equal(score.tests, 4);
	assert.equal(score.passing, 2);
	assert.equal(score.score, 62.5);
	assert.equal(score.gap, 31.25);
	assert.equal(score.flaky, 6.25);
	assert.deepEqual(score.causes, { uninvestigated: { tests: 2, loss: 31.25 } });
});

describe('areas', () => {
	test('a test belongs to the area that lists its closest directory', () => {
		assert.equal(areaOf('/dom/nodes/Node-appendChild.html'), 'dom');
		assert.equal(areaOf('/dom/events/Event-type.html'), 'events');
		assert.equal(areaOf('/dom/nodes/insertion-removing-steps/insertion-removing-steps-script.window.html'), 'scripts');
		assert.equal(areaOf('/fetch/api/basic/accept-header.any.html'), undefined);
	});

	test('tests are selected by area, directory and file', () => {
		const tests = ['/dom/nodes/a.html', '/dom/nodes/b.html?x', '/dom/events/c.html'].map((url) => ({
			url,
			area: areaOf(url)!,
			isLong: false,
		}));
		const select = (...selection: string[]) => selectTests(tests, selection).map(({ url }) => url);
		assert.deepEqual(select('events'), ['/dom/events/c.html']);
		assert.deepEqual(select('dom/nodes'), ['/dom/nodes/a.html', '/dom/nodes/b.html?x']);
		assert.deepEqual(select('third_party/wpt/dom/nodes/b.html'), ['/dom/nodes/b.html?x']);
		assert.equal(select().length, 3);
		assert.throws(() => select('dom/node'), /is not an area/);
	});
});
