import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('document.startViewTransition in fragments', async ({ page }) => {
	await page.goto('/reframed-view-transitions/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: reframed-view-transitions');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the fragment renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('reframed-view-transitions fragment');
	});

	const supported = await page.evaluate(() => typeof document.startViewTransition === 'function');
	test.skip(!supported, 'this browser does not support view transitions');

	await step('ensure the update callback runs', async () => {
		await expect(fragment.locator('#update-ran')).toHaveText('yes');
		await expect(fragment.locator('#options-update-ran')).toHaveText('yes');
	});

	await step('ensure the transition is skipped and finishes', async () => {
		await expect(fragment.locator('#ready')).toHaveText('rejected: InvalidStateError');
		await expect(fragment.locator('#finished')).toHaveText('yes');
	});
});
