import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('only the images for the screen are downloaded, and they do not wait for a slow script', async ({ page }) => {
	const requested: string[] = [];
	await page.route('**/fragment-pictures/*.svg', async (route) => {
		requested.push(new URL(route.request().url()).pathname.split('/').pop()!);
		await route.fulfill({
			headers: { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=60' },
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>',
		});
	});
	// the script arrives once the image after it was requested
	await page.route('**/fragment-pictures/slow.js', async (route) => {
		await expect.poll(() => requested.includes('after-large.svg')).toBe(true);
		await route.fulfill({ contentType: 'text/javascript', body: '' });
	});

	await page.goto('/fragment-pictures/');
	const fragment = page.locator('web-fragment');
	const density = await page.evaluate(() => devicePixelRatio);

	await step('all images are displayed', async () => {
		await expect(fragment.locator('#before')).toHaveJSProperty('naturalWidth', 8);
		await expect(fragment.locator('#density')).toHaveJSProperty('naturalWidth', 8 / density);
		await expect(fragment.locator('#after')).toHaveJSProperty('naturalWidth', 8);
	});

	await step('only the images for this screen were requested, once each', () => {
		expect(requested.sort()).toEqual(['after-large.svg', 'before-large.svg', `density-${density}x.svg`]);
	});

	await step('no image fires an error event, or a second load event', async () => {
		// in a pierced fragment, the images can load before the first script runs
		await expect(fragment.locator('#events')).toHaveText(/^(load (before|density|after);){0,3}$/);
		for (const id of ['before', 'density', 'after']) {
			await expect(fragment.locator('#events')).not.toHaveText(new RegExp(`load ${id};.*load ${id};`));
		}
	});

	await step('the images have their attributes in the order of the html', async () => {
		for (const id of ['before', 'after']) {
			const html = await fragment.locator(`#${id}`).evaluate((image) => image.outerHTML);
			expect(html).toBe(`<img id="${id}" src="/fragment-pictures/${id}-small.svg" alt="${id} the script">`);
		}
	});
});
