import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// writable-dom, which streams in the html of fragments that aren't pierced, still waits forever for such a script
test.skip(process.env.PIERCING === 'false');

test('reframed: scripts do not wait for a legacy <script for event>, which never runs', async ({ page }) => {
	await page.goto('/reframed-legacy-event-scripts/');
	const fragment = page.locator('web-fragment[fragment-id="reframed-legacy-event-scripts"]');
	const fragmentContext = await getFragmentContext(fragment);

	await expect
		.poll(() => fragmentContext.evaluate('executionOrder'))
		.toEqual(['window load script', 'inline script', 'DOMContentLoaded']);
});
