import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('reframed: a fragment keeps loading after scripts that remove themselves', async ({ page }) => {
	await page.goto('/reframed-self-removing-scripts/');
	const fragment = page.locator('web-fragment[fragment-id="reframed-self-removing-scripts"]');

	await step('the html after the scripts is rendered', async () => {
		await expect(fragment.getByRole('heading')).toHaveText('reframed-self-removing-scripts fragment');
		await expect(fragment.locator('#last-element')).toBeVisible();
	});

	await step('all scripts run, and the fragment finishes loading', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		await expect
			.poll(async () => ((await fragmentContext.evaluate('executionOrder')) as string[]).toSorted())
			.toEqual(['DOMContentLoaded', 'first script', 'inline script', 'load', 'second script']);
	});

	await step('the scripts are gone', async () => {
		await expect(fragment.locator('body script, wf-body script')).toHaveCount(0);
	});
});
