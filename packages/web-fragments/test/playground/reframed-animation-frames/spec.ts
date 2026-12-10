import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('requestAnimationFrame and cancelAnimationFrame in fragments', async ({ page }) => {
	await page.goto('/reframed-animation-frames/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: reframed-animation-frames');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the fragment renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('reframed-animation-frames fragment');
	});

	await step('ensure requestAnimationFrame callbacks run', async () => {
		await expect(fragment.locator('#raf-ran')).toHaveText('yes');
	});

	await step('ensure cancelAnimationFrame cancels a callback', async () => {
		// wait for a few frames, so the cancelled callback would have run by now
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))),
		);
		await expect(fragment.locator('#cancelled-raf-ran')).toHaveText('no');
	});
});
