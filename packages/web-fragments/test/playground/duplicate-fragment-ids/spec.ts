import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		fragmentEvents: Array<{ section: string; type: string; message?: string }>;
		addDuplicate(): void;
		replaceFirst(exitAnimationMs?: number): void;
	}
}

const browserMessage =
	'Web Fragments: this page contains more than one bound <web-fragment fragment-id="test.duplicate-fragment-ids">. ' +
	"A bound fragment shares the page's location, so only the first element shows it. " +
	'To show it a second time, register it again under another fragmentId, and give the second element that id: ' +
	'https://web-fragments.dev/documentation/elements/#showing-a-fragment-more-than-once';

const load = (section: string) => ({ section, type: 'load' });
const duplicateError = (section: string) => ({ section, type: 'error', message: browserMessage });

const eventsOf = (page: Page, section: string) =>
	page.evaluate((id) => window.fragmentEvents.filter((event) => event.section === id), section);

const sections = (page: Page) => ({
	first: page.getByRole('region', { name: 'First' }),
	second: page.getByRole('region', { name: 'Second' }),
	added: page.getByRole('region', { name: 'Added' }),
});

function collectDuplicateErrors(page: Page) {
	const errors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error' && message.text() === browserMessage) errors.push(message.text());
	});
	return errors;
}

test('a second bound <web-fragment> in the page html fails right away, for good', async ({ page }) => {
	const duplicateErrors = collectDuplicateErrors(page);
	await page.goto('/duplicate-fragment-ids/');
	const { first, second } = sections(page);

	await step('the first element shows the fragment', async () => {
		await expect(first.getByRole('heading')).toHaveText('hello world!');
		await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);
	});

	await step('the second element logs the error and fires error, without waiting', async () => {
		expect(await eventsOf(page, 'second')).toEqual([duplicateError('second')]);
		expect(duplicateErrors).toHaveLength(1);
		await expect(second.getByRole('heading')).toHaveCount(0);
	});

	await step('it stays empty when the first element is removed', async () => {
		await first.locator('web-fragment').evaluate((fragment) => fragment.remove());
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1000)));
		await expect(second.getByRole('heading')).toHaveCount(0);
		expect(await eventsOf(page, 'second')).toEqual([duplicateError('second')]);
		await expect(page.locator('iframe[name="wf:test.duplicate-fragment-ids"]')).toHaveCount(0);
	});

	expect(duplicateErrors).toHaveLength(1);
});

test('a bound <web-fragment> added next to an older one fails right away, for good', async ({ page }) => {
	const duplicateErrors = collectDuplicateErrors(page);
	await page.goto('/duplicate-fragment-ids/');
	const { first, added } = sections(page);
	await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);

	// also when the older one leaves soon after, for example once its exit animation is done
	await page.evaluate(() => window.replaceFirst(500));
	await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first'), duplicateError('first')]);
	expect(duplicateErrors).toHaveLength(2);

	await page.evaluate(() => window.addDuplicate());
	await expect.poll(() => eventsOf(page, 'added')).toEqual([duplicateError('added')]);
	expect(duplicateErrors).toHaveLength(3);

	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1000)));
	await expect(first.locator('web-fragment')).toHaveCount(1);
	await expect(first.getByRole('heading')).toHaveCount(0);
	await expect(added.getByRole('heading')).toHaveCount(0);
	expect(duplicateErrors).toHaveLength(3);
});

test('replacing a <web-fragment> in one go reports nothing', async ({ page }) => {
	const duplicateErrors = collectDuplicateErrors(page);
	await page.goto('/duplicate-fragment-ids/');
	const { first, second } = sections(page);

	// this test is about a page without a duplicate in its html
	await second.locator('web-fragment').evaluate((fragment) => fragment.remove());
	await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);
	const duplicateErrorsBefore = duplicateErrors.length;

	await page.evaluate(() => window.replaceFirst(0));

	await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first'), load('first')]);
	await expect(first.locator('web-fragment')).toHaveCount(1);
	await expect(first.getByRole('heading')).toHaveText('hello world!');
	await expect(page.locator('iframe[name="wf:test.duplicate-fragment-ids"]')).toHaveCount(1);
	expect(duplicateErrors).toHaveLength(duplicateErrorsBefore);
});

// the gateway only sees the page when it pierces the fragment into it
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	test('in development the gateway shows its error in the second element', async ({ page }) => {
		await page.goto('/duplicate-fragment-ids/');

		await expect(page.getByRole('region', { name: 'Second' }).locator('web-fragment')).toContainText(
			'the app shell for /duplicate-fragment-ids/ contains more than one bound <web-fragment fragment-id="test.duplicate-fragment-ids">',
		);
	});
