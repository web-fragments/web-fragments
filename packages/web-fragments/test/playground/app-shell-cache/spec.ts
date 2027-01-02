import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// The app shell answers the app's fetch() of a page url of the fragment itself, and lets the browser cache the answer for
// a minute, see the app-shell-cache parts of vite.config.ts. A page load of the same url must still get the fragment.

test("a page load doesn't get the app shell's cached answer to a fetch() of the same url", async ({ page }) => {
	await page.goto('/app-shell-cache/app.html');

	await step("the app's fetch() gets the app shell's answer", async () => {
		expect(await page.evaluate(async () => (await fetch('/app-shell-cache/shop/item')).text())).toBe('app shell data');
	});

	await step("a page load of the same url gets the app shell's page with the fragment", async () => {
		await page.goto('/app-shell-cache/shop/item');
		await expect(page.locator('h1')).toHaveText('WF Playground: app-shell-cache');
		await expect(page.locator('web-fragment').getByRole('heading')).toHaveText('shop');
	});
});
