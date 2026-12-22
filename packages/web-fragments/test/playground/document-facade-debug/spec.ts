import { test, expect, Locator } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
const warnings: string[] = [];

beforeEach(async ({ page }) => {
	warnings.length = 0;
	page.on('console', (message) => {
		if (message.type() === 'warning') warnings.push(message.text());
	});

	await page.goto('/document-facade-debug/');

	fragment = page.locator('web-fragment');
	await expect(fragment.getByRole('heading')).toHaveText('document-facade-debug fragment');
});

test('document facade: debug mode keeps the fragment document intact', async () => {
	await step('instanceof, constructor and virtualized members work', async () => {
		const checkboxes = await fragment.locator('input[type=checkbox]').all();
		expect(checkboxes.length).toBe(4);

		for (const checkbox of checkboxes) {
			await expect(checkbox).toBeChecked();
		}
	});

	await step('feature detection of an unaudited member is reported', async () => {
		await expect
			.poll(() => warnings.some((warning) => warning.includes(`'document.caretPositionFromPoint'`)))
			.toBe(true);
	});
});
