import { test, expect, Locator, Frame } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let fragmentContext: Frame;

beforeEach(async ({ page }) => {
	await page.goto('/reframed-init-events/');

	fragment = page.locator('web-fragment');
	fragmentContext = await getFragmentContext(fragment);

	await expect(fragment.getByRole('heading')).toHaveText('reframed-init-events fragment');
});

test('reframed: init events', async ({ page }) => {
	await step('ensure the test harness app loaded', async () => {
		await expect(page).toHaveTitle('WF Playground: reframed-init-events');
		await expect(page.locator('h1')).toHaveText('WF Playground: reframed-init-events');
	});

	const checkboxes = page.locator('input[type=checkbox]');

	//3 in shell app, 3 in fragment
	await expect(checkboxes).toHaveCount(6);

	for (const checkbox of await checkboxes.all()) {
		await expect(checkbox).toBeChecked();
	}
});
