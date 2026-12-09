import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

beforeEach(async ({ page }) => {
	await page.goto('/layered-styles/');
	await expect(page.locator('web-fragment').locator('h2')).toHaveText('Layered styles');
});

test('layered app styles override the default display of wf-body', async ({ page }) => {
	await expect(page.locator('web-fragment').locator('wf-body')).toHaveCSS('display', 'flex');
});

test('layered app styles in the host override the default display of web-fragment', async ({ page }) => {
	await expect(page.locator('web-fragment')).toHaveCSS('display', 'grid');
});

test('app styles cannot reveal wf-head', async ({ page }) => {
	await expect(page.locator('web-fragment').locator('wf-head')).toHaveCSS('display', 'none');
});
