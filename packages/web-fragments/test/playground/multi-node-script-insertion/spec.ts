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
 * Scripts passed to the multi-node insertion methods (append, prepend, replaceChildren, replaceWith, before, after)
 * run exactly once, in argument order, in the fragment's JS context, and never in the main window.
 */
test('multi-node script insertion in fragments', async ({ page }) => {
	const mainWindowErrors: string[] = [];
	page.on('pageerror', (error) => mainWindowErrors.push(error.message));

	await page.goto('/multi-node-script-insertion/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: multi-node-script-insertion');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the fragment renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('multi-node-script-insertion fragment');
	});

	await step('every script ran once, in order, in the fragment JS context', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		await expect
			.poll(() => fragmentContext.evaluate(() => window.__ran))
			.toEqual([
				'append-1',
				'append-2',
				'prepend-1',
				'prepend-2',
				'replace-children-1',
				'replace-children-2',
				'replace-with-1',
				'replace-with-2',
				'before-1',
				'before-2',
				'after-1',
				'after-2',
				'nested-element',
				'nested-fragment',
				'moved',
			]);
	});

	await step('no script ran in the main window', async () => {
		expect(await page.evaluate(() => '__ran' in window)).toBe(false);
		expect(mainWindowErrors).toEqual([]);
	});

	await step('the inserted nodes landed where the native methods put them', async () => {
		await expect(fragment.locator('#append script')).toHaveCount(2);
		await expect(fragment.locator('#prepend script')).toHaveCount(2);
		await expect(fragment.locator('#replace-children script')).toHaveCount(2);
		await expect(fragment.locator('#replace-with > script')).toHaveCount(2);
		await expect(fragment.locator('#replace-with > span')).toHaveCount(0);
		await expect(fragment.locator('#before-after > *')).toHaveCount(5);
		await expect(fragment.locator('#mixed')).toContainText('text-before');
		await expect(fragment.locator('#mixed')).toContainText('text-after');
		await expect(fragment.locator('#empty > *')).toHaveCount(0);
		await expect(fragment.locator('#move-to script')).toHaveCount(1);
	});
});
