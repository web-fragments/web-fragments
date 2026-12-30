import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		fragmentEvents: string[];
	}
}

const sections = (page: Page) => ({
	featured: page.getByRole('region', { name: 'Featured' }),
	product: page.getByRole('region', { name: 'Product' }),
	related: page.getByRole('region', { name: 'Related' }),
});

test('unbound copies of a fragment load next to each other and next to the bound one', async ({ page }) => {
	const consoleErrors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error' && message.text().includes('Web Fragments:')) consoleErrors.push(message.text());
	});

	await page.goto('/unbound-fragment-copies/');
	const { featured, product, related } = sections(page);

	await step('each element shows its own content', async () => {
		await expect(featured.getByRole('heading')).toHaveText('Product card');
		await expect(featured.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/card?sku=1');
		await expect(product.getByRole('heading')).toHaveText('Product page');
		await expect(product.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/');
		await expect(related.getByRole('heading')).toHaveText('Product card');
		await expect(related.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/card?sku=2');
	});

	await step('navigating in one unbound copy leaves the others and the page alone', async () => {
		await featured.getByRole('button').click();
		await expect(featured.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/card?sku=1&tab=reviews');
		await expect(related.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/card?sku=2');
		await expect(product.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/');
		await expect(page).toHaveURL('/unbound-fragment-copies/');
	});

	await step('navigating in the bound fragment changes the location of the page only', async () => {
		await product.getByRole('button').click();
		await expect(page).toHaveURL('/unbound-fragment-copies/?tab=reviews');
		await expect(related.getByRole('paragraph')).toHaveText('/unbound-fragment-copies/card?sku=2');
	});

	await step('every element fires load, and none is reported as a duplicate', async () => {
		// longer than <web-fragment> waits before it reports a duplicate
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 2200)));
		const events: string[] = await page.evaluate(() => window.fragmentEvents);
		expect(events.sort()).toEqual(['Featured: load', 'Product: load', 'Related: load']);
		expect(consoleErrors).toEqual([]);
	});
});
