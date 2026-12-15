import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		fragmentEvents: Array<{ section: string; type: string; message?: string }>;
		addDuplicate(): void;
		replaceFirst(): void;
	}
}

const browserMessage =
	'Web Fragments: this page contains more than one <web-fragment fragment-id="duplicate-fragment-ids">. ' +
	'A fragment can be on a page only once, so only the first element shows it. ' +
	'To show a fragment twice, register it a second time with another fragmentId.';

test('a second <web-fragment> with the same fragment-id reports an error and stays empty', async ({ page }) => {
	const consoleErrors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text());
	});

	await page.goto('/duplicate-fragment-ids/');

	const first = page.getByRole('region', { name: 'First' });
	const second = page.getByRole('region', { name: 'Second' });
	const added = page.getByRole('region', { name: 'Added' });
	const eventsOf = (section: string) =>
		page.evaluate((id) => window.fragmentEvents.filter((event) => event.section === id), section);

	await step('the first element shows the fragment', async () => {
		await expect(first.getByRole('heading')).toHaveText('hello world!');
		await expect.poll(() => eventsOf('first')).toEqual([{ section: 'first', type: 'load' }]);
	});

	await step('the second element dispatches an error event and logs the error', async () => {
		await expect
			.poll(() => eventsOf('second'))
			.toEqual([{ section: 'second', type: 'error', message: browserMessage }]);
		expect(consoleErrors).toContain(browserMessage);
		await expect(second.getByRole('heading')).toHaveCount(0);
	});

	await step('an element that the app adds later reports the error too', async () => {
		await page.evaluate(() => window.addDuplicate());
		await expect.poll(() => eventsOf('added')).toEqual([{ section: 'added', type: 'error', message: browserMessage }]);
		await expect(added.getByRole('heading')).toHaveCount(0);
	});

	await step('replacing the element in one go is not a duplicate', async () => {
		await page.evaluate(() => window.replaceFirst());
		await expect(first.getByRole('heading')).toHaveText('hello world!');
		await expect
			.poll(() => eventsOf('first'))
			.toEqual([
				{ section: 'first', type: 'load' },
				{ section: 'first', type: 'load' },
			]);
	});
});

// the gateway only sees the page when it pierces the fragment into it
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	test('in development the gateway shows its error in the second element', async ({ page }) => {
		await page.goto('/duplicate-fragment-ids/');

		await expect(page.getByRole('region', { name: 'Second' }).locator('web-fragment')).toContainText(
			'the app shell for /duplicate-fragment-ids/ contains more than one <web-fragment fragment-id="duplicate-fragment-ids">',
		);
	});
