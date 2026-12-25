import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		__ran?: string[];
	}
}

/**
 * Scripts inserted with Range's insertNode() and surroundContents() run exactly once, in the fragment's JS context, and
 * never in the main window.
 */
test('range script insertion in fragments', async ({ page }) => {
	const mainWindowErrors: string[] = [];
	page.on('pageerror', (error) => mainWindowErrors.push(error.message));

	await page.goto('/range-script-insertion/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: range-script-insertion');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the fragment renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('range-script-insertion fragment');
	});

	await step('every script ran once, in the fragment JS context', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		await expect
			.poll(() => fragmentContext.evaluate(() => window.__ran))
			.toEqual(['create-range', 'new-range', 'nested-element', 'surround-contents']);
	});

	await step('no script ran in the main window', async () => {
		expect(await page.evaluate(() => '__ran' in window)).toBe(false);
		expect(mainWindowErrors).toEqual([]);
	});

	await step('the inserted nodes landed where the native methods put them', async () => {
		await expect(fragment.locator('#create-range > script')).toHaveCount(1);
		await expect(fragment.locator('#new-range > script')).toHaveCount(1);
		await expect(fragment.locator('#nested > div > script')).toHaveCount(1);
		await expect(fragment.locator('#surround-contents > script')).toHaveCount(1);
	});
});
