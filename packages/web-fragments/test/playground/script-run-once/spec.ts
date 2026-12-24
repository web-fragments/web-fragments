import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		__runs?: string[];
		__fragmentScriptDone?: boolean;
		__domContentLoaded?: boolean;
	}
}

// Firefox ignores the whitespace around `module` too: https://github.com/whatwg/html/pull/13031
const getExpectedRuns = (browserName: string) =>
	browserName === 'firefox' ? [...expectedRuns, 'static-padded-module'] : expectedRuns;

const expectedRuns = [
	'static',
	'application-javascript',
	'mixed-case',
	'padded-type',
	'empty-type',
	'flip-reinserted',
	'flip-cloned',
	'late-text-appended',
	'late-attribute',
	'late-text',
	'late-text-content',
	'late-inner-text',
	'late-inner-html',
	'late-src-property',
	'late-src-attribute',
	'late-text-detached',
	'late-text-sibling',
	'own-members-configurable',
	'own-members-locked',
	'own-member-defined-later',
	'non-extensible',
	'retried-insertion',
	'inline-module',
	'src-classic',
	'src-module',
];

async function loadFragment(page: Page) {
	await page.goto('/script-run-once/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: script-run-once');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the fragment renders and its scripts finish', async () => {
		await expect(fragment.locator('h2')).toHaveText('script-run-once fragment');
		const fragmentContext = await getFragmentContext(fragment);
		await expect.poll(() => fragmentContext.evaluate(() => window.__fragmentScriptDone)).toBe(true);
	});

	return getFragmentContext(fragment);
}

test('scripts run only where the platform would run them, and only in the fragment', async ({ page, browserName }) => {
	const fragmentContext = await loadFragment(page);

	// external and module scripts run asynchronously, so wait for them and compare without order
	await expect
		.poll(async () => [...((await fragmentContext.evaluate(() => window.__runs)) ?? [])].sort())
		.toEqual([...getExpectedRuns(browserName)].sort());
	expect(await page.evaluate(() => '__runs' in window)).toBe(false);
	await expect.poll(() => fragmentContext.evaluate(() => window.__domContentLoaded)).toBe(true);
});

test('moving the fragment in the host page runs none of its scripts again', async ({ page, browserName }) => {
	const fragmentContext = await loadFragment(page);
	await expect
		.poll(async () => (await fragmentContext.evaluate(() => window.__runs))?.length)
		.toBe(getExpectedRuns(browserName).length);

	await page.evaluate(() => {
		document.getElementById('second-container')!.append(document.querySelector('web-fragment')!);
	});
	// give any script the move connected a chance to run
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));

	expect(await page.evaluate(() => window.__runs ?? null)).toBeNull();
	await expect(page.locator('#second-container web-fragment h2')).toHaveText('script-run-once fragment');
});
