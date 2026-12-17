import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		__order?: string[];
		__dataBlockNoModule?: boolean;
	}
}

test('scripts that do not block the html parser do not stop the rest of the fragment from rendering', async ({
	page,
}) => {
	const dataBlockRequests: string[] = [];
	page.on('request', (request) => {
		if (request.url().includes('data-block.js')) dataBlockRequests.push(request.url());
	});

	await page.goto('/streamed-non-blocking-scripts/');
	const fragment = page.locator('web-fragment');

	await step('the html after each script renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('streamed-non-blocking-scripts fragment');
		await expect(fragment.locator('#after-data-block')).toBeVisible();
		await expect(fragment.locator('#after-module')).toBeVisible();
		await expect(fragment.locator('#end')).toBeVisible();
	});

	await step('the other scripts run in the order in which the browser runs them', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		await expect
			.poll(() => fragmentContext.evaluate(() => window.__order))
			.toEqual(expect.arrayContaining(['blocking', 'inline', 'module', 'DOMContentLoaded']));

		const order = await fragmentContext.evaluate(() => window.__order!);
		if (process.env.PIERCING === 'false') {
			expect(order).toEqual(['blocking', 'inline', 'module', 'DOMContentLoaded']);
		} else {
			// In a pierced fragment, inline scripts don't wait for the external scripts before them yet, see PR #425.
			expect(order.filter((entry) => entry !== 'inline')).toEqual(['blocking', 'module', 'DOMContentLoaded']);
		}
		expect(await fragmentContext.evaluate(() => window.__dataBlockNoModule)).toBe(false);
	});

	await step('the data block is neither downloaded nor run', async () => {
		expect(dataBlockRequests).toEqual([]);
		expect(await page.evaluate(() => '__order' in window)).toBe(false);
	});
});
