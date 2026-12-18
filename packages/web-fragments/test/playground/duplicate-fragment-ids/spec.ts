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

// how long <web-fragment> waits before it reports a duplicate
const GRACE_PERIOD_MS = 2000;

const browserMessage =
	'Web Fragments: this page contains more than one bound <web-fragment fragment-id="duplicate-fragment-ids">. ' +
	"A bound fragment shares the page's location, so only the first element shows it. " +
	'This element will show the fragment once the first one is removed. ' +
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

/** Waits in the page, so that its timers for elements that are in the page now have fired. */
const waitForGracePeriod = (page: Page) =>
	page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), GRACE_PERIOD_MS + 200);

test('a second bound <web-fragment> with the same fragment-id stays empty and reports an error', async ({ page }) => {
	const duplicateErrors = collectDuplicateErrors(page);
	await page.goto('/duplicate-fragment-ids/');
	const { first, second, added } = sections(page);

	await step('the first element shows the fragment', async () => {
		await expect(first.getByRole('heading')).toHaveText('hello world!');
		await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);
	});

	await step('the second element dispatches an error event and logs the error', async () => {
		await expect.poll(() => eventsOf(page, 'second')).toEqual([duplicateError('second')]);
		expect(duplicateErrors).toHaveLength(1);
		await expect(second.getByRole('heading')).toHaveCount(0);
	});

	await step('an element that the app adds later reports the error once, after the grace period', async () => {
		await page.evaluate(() => window.addDuplicate());
		expect(await eventsOf(page, 'added')).toEqual([]);
		await waitForGracePeriod(page);
		expect(await eventsOf(page, 'added')).toEqual([duplicateError('added')]);
		expect(duplicateErrors).toHaveLength(2);
		await expect(added.getByRole('heading')).toHaveCount(0);
	});
});

test('a waiting <web-fragment> takes over when the first one is removed', async ({ page }) => {
	const duplicateErrors = collectDuplicateErrors(page);
	await page.goto('/duplicate-fragment-ids/');
	const { first, second, added } = sections(page);

	await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);
	await page.evaluate(() => window.addDuplicate());
	await expect.poll(() => eventsOf(page, 'second')).toEqual([duplicateError('second')]);
	await expect.poll(() => eventsOf(page, 'added')).toEqual([duplicateError('added')]);

	await step('the element that has waited the longest shows the fragment and fires load', async () => {
		await first.locator('web-fragment').evaluate((fragment) => fragment.remove());
		await expect(second.getByRole('heading')).toHaveText('hello world!');
		await expect.poll(() => eventsOf(page, 'second')).toEqual([duplicateError('second'), load('second')]);
		await expect(added.getByRole('heading')).toHaveCount(0);
		await expect(page.locator('iframe[name="wf:duplicate-fragment-ids"]')).toHaveCount(1);
	});

	await step("the gateway's error is gone from the element", async () => {
		await expect(second.locator('web-fragment')).not.toContainText('Web Fragments:');
	});

	await step('then it is the turn of the next one', async () => {
		await second.locator('web-fragment').evaluate((fragment) => fragment.remove());
		await expect(added.getByRole('heading')).toHaveText('hello world!');
		await expect.poll(() => eventsOf(page, 'added')).toEqual([duplicateError('added'), load('added')]);
		await expect(page.locator('iframe[name="wf:duplicate-fragment-ids"]')).toHaveCount(1);
	});

	expect(duplicateErrors).toHaveLength(2);
});

for (const { name, exitAnimationMs } of [
	{ name: 'in one go', exitAnimationMs: 0 },
	{ name: 'after an exit animation', exitAnimationMs: 500 },
]) {
	test(`replacing a <web-fragment> ${name} reports nothing`, async ({ page }) => {
		const duplicateErrors = collectDuplicateErrors(page);
		await page.goto('/duplicate-fragment-ids/');
		const { first, second } = sections(page);

		// this test is about a page without a lasting duplicate
		await second.locator('web-fragment').evaluate((fragment) => fragment.remove());
		await expect.poll(() => eventsOf(page, 'first')).toEqual([load('first')]);

		await page.evaluate((ms) => window.replaceFirst(ms), exitAnimationMs);
		await waitForGracePeriod(page);

		await expect(first.locator('web-fragment')).toHaveCount(1);
		await expect(first.getByRole('heading')).toHaveText('hello world!');
		expect(await eventsOf(page, 'first')).toEqual([load('first'), load('first')]);
		expect(duplicateErrors).toEqual([]);
	});
}

// the gateway only sees the page when it pierces the fragment into it
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	test('in development the gateway shows its error in the second element', async ({ page }) => {
		await page.goto('/duplicate-fragment-ids/');

		await expect(page.getByRole('region', { name: 'Second' }).locator('web-fragment')).toContainText(
			'the app shell for /duplicate-fragment-ids/ contains more than one bound <web-fragment fragment-id="duplicate-fragment-ids">',
		);
	});
