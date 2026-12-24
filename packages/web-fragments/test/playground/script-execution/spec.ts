import { test as base, expect } from '@playwright/test';
import { groups } from './cases';
import { getKnownGap } from './known-gaps';
import { expectedIn, flatten, runInFragment } from './run-case';
import { startScriptExecutionServers } from './server';
import type { FragmentMode, Origins } from './types';

const runKnownGaps = process.env.KNOWN_GAPS === 'true';
const mode: FragmentMode = process.env.PIERCING === 'false' ? 'fetched' : 'pierced';

const test = base.extend<object, { origins: Origins }>({
	origins: [
		// Playwright reads the names of the fixtures from this pattern, so it has to be there
		// oxlint-disable-next-line no-empty-pattern
		async ({}, use) => {
			const servers = await startScriptExecutionServers(groups);
			await use(servers.origins);
			servers.close();
		},
		{ scope: 'worker' },
	],
});

// Each case is a page that logs what it does. As a fragment, it must log the same as on its own in the same browser.
// README.md describes how to add a case. SCRIPT-EXECUTION-COVERAGE.md, next to the source, lists all of them.
for (const { group, cases } of groups) {
	test.describe(group, () => {
		for (const testCase of cases) {
			test(`${testCase.id}: ${testCase.title}`, async ({ context, browserName, origins }) => {
				const expected = expectedIn(testCase, browserName);
				test.skip(!expected, `${browserName} doesn't support the feature`);
				const gap = getKnownGap(testCase.id, browserName, mode);
				// With KNOWN_GAPS=true, the known gaps run too, and fail if they work now.
				test.fail(!!gap && runKnownGaps, `known gap: ${gap?.id}`);
				test.skip(!!gap && !runKnownGaps, `known gap: ${gap?.id}`);

				if (testCase.settle) test.setTimeout(10_000 + 3 * testCase.settle);
				const log = flatten(expected!);
				expect(await runInFragment(context, testCase, mode, origins, expected!)).toEqual({
					fragment: log,
					standalone: log,
				});
			});
		}
	});
}
