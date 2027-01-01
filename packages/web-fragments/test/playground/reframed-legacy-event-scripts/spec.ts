import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('reframed: scripts do not wait for a legacy <script for event>, which never runs', async ({ page }) => {
	await page.goto('/reframed-legacy-event-scripts/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-legacy-event-scripts"]');
	const fragmentContext = await getFragmentContext(fragment);

	await expect
		.poll(() => fragmentContext.evaluate(() => window.executionOrder))
		.toEqual([
			'window onload',
			'window onload variant',
			'for without event',
			'inline script',
			'deferred window onload',
			'DOMContentLoaded',
		]);
});
