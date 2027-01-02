import { readFile } from 'node:fs/promises';
import { test, expect, type Frame, type Locator, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

declare global {
	interface Window {
		fragmentEvents: string[];
		initialNavigationState: unknown;
		entryChanges: number;
	}
}

const CART = '/unbound-fragment-navigation/cart';
const PAYMENT = '/unbound-fragment-navigation/payment';

let widget: Locator;
let copy: Locator;
let scriptRuns: string[];

beforeEach(failOnBrowserErrors);

beforeEach(async ({ page }) => {
	scriptRuns = [];
	page.on('console', (message) => {
		if (message.text().startsWith('script runs: ')) scriptRuns.push(message.text().replace('script runs: ', ''));
	});

	// so that the browser has a page to go back to
	await page.goto('/');
	await page.goto('/unbound-fragment-navigation/');
	widget = page.getByRole('region', { name: 'Widget' });
	copy = page.getByRole('region', { name: 'Copy' });
	await expect(widget.getByRole('heading')).toHaveText('Cart');
	await expect(copy.getByRole('heading')).toHaveText('Cart');
	await expect.poll(() => fragmentEvents(page)).toHaveLength(2);
	await page.evaluate(() => (window.fragmentEvents = []));
	scriptRuns.length = 0;
});

const fragmentEvents = (page: Page) => page.evaluate(() => window.fragmentEvents);

/** The JavaScript contexts of the fragments that are on the page. The first one is the widget's, until it navigates. */
const fragmentContexts = (page: Page) => page.frames().filter((frame) => frame.name().startsWith('wf:'));

/** Finds the widget's context by a mark, because a new page gets a new context. */
async function getWidgetContext(page: Page): Promise<Frame> {
	await widget.locator('h2').evaluate((heading) => heading.setAttribute('data-widget', ''));
	for (const context of fragmentContexts(page)) {
		if (await context.evaluate(() => !!document.querySelector('h2[data-widget]'))) return context;
	}
	throw new Error("the widget doesn't have a JavaScript context");
}

/** Runs code in the widget that can end its JavaScript context. */
async function run(page: Page, code: () => void) {
	const context = await getWidgetContext(page);
	await context.evaluate(`setTimeout(${code.toString()})`);
}

async function expectPage(heading: string, path: string) {
	await expect(widget.getByRole('heading')).toHaveText(heading);
	await expect(widget.getByRole('paragraph')).toHaveText(path);
}

/** Checks that nothing but the widget changed. */
async function expectHostUntouched(page: Page, hostHistoryLength: number) {
	await expect(page).toHaveURL('/unbound-fragment-navigation/');
	expect(await page.evaluate(() => history.length)).toBe(hostHistoryLength);
	await expect(widget.locator('web-fragment')).toHaveAttribute('src', CART);
	await expect(copy.getByRole('heading')).toHaveText('Cart');
	await expect(copy.getByRole('paragraph')).toHaveText(CART);
	await expect.poll(() => fragmentContexts(page).length).toBe(2);
}

for (const [name, navigate] of [
	['location.href', () => (location.href = '/unbound-fragment-navigation/payment?step=1#card')],
	['location.replace()', () => location.replace('/unbound-fragment-navigation/payment?step=1#card')],
	['navigation.navigate()', () => navigation.navigate('/unbound-fragment-navigation/payment?step=1#card')],
] as const) {
	test(`an unbound fragment that navigates with ${name} loads the new page in place`, async ({ page }) => {
		test.skip(
			name === 'navigation.navigate()' && !(await page.evaluate(() => 'navigation' in window)),
			'no Navigation API',
		);
		const hostHistoryLength = await page.evaluate(() => history.length);

		await run(page, navigate);
		await expectPage('Payment', `${PAYMENT}?step=1#card`);
		await expect.poll(() => fragmentEvents(page)).toEqual(['Widget: load']);
		expect(scriptRuns).toEqual(['payment']);
		await expectHostUntouched(page, hostHistoryLength);

		await step("the browser's back button leaves the host page", async () => {
			await page.goBack();
			await expect(page).toHaveURL('/');
		});
	});
}

test('location.reload() in an unbound fragment loads its current url, and keeps its history', async ({ page }) => {
	const hostHistoryLength = await page.evaluate(() => history.length);

	await run(page, () => {
		history.pushState({ step: 2 }, '', '/unbound-fragment-navigation/payment?step=2');
		location.reload();
	});
	await expectPage('Payment', `${PAYMENT}?step=2`);
	await expect.poll(() => fragmentEvents(page)).toEqual(['Widget: load']);
	expect(scriptRuns).toEqual(['payment']);

	const context = await getWidgetContext(page);
	expect(await context.evaluate(() => ({ state: history.state, length: history.length }))).toEqual({
		state: { step: 2 },
		length: 2,
	});
	await expectHostUntouched(page, hostHistoryLength);
});

test('an unbound fragment can go back and forward between its pages', async ({ page }) => {
	const hostHistoryLength = await page.evaluate(() => history.length);

	await run(page, () => {
		history.replaceState({ items: 3 }, '');
		location.href = '/unbound-fragment-navigation/payment';
	});
	await expectPage('Payment', PAYMENT);
	await run(page, () => history.pushState({}, '', '?step=2'));

	await step('back within the page', async () => {
		await run(page, () => history.back());
		const context = await getWidgetContext(page);
		await expect.poll(() => context.evaluate(() => location.pathname + location.search)).toBe(PAYMENT);
		expect(scriptRuns).toEqual(['payment']);
	});

	await step('back to the previous page', async () => {
		await run(page, () => history.back());
		await expectPage('Cart', CART);
		const context = await getWidgetContext(page);
		expect(await context.evaluate(() => ({ state: history.state, length: history.length }))).toEqual({
			state: { items: 3 },
			length: 3,
		});
	});

	await step('forward to the next page', async () => {
		await run(page, () => history.forward());
		await expectPage('Payment', PAYMENT);
	});

	expect(scriptRuns).toEqual(['payment', 'cart', 'payment']);
	await expectHostUntouched(page, hostHistoryLength);
});

test('the last of several navigations of an unbound fragment wins', async ({ page }) => {
	const hostHistoryLength = await page.evaluate(() => history.length);

	await run(page, () => {
		location.href = '/unbound-fragment-navigation/cart?first';
		location.href = '/unbound-fragment-navigation/payment?last';
	});
	await expectPage('Payment', `${PAYMENT}?last`);
	await expect.poll(() => fragmentEvents(page)).toEqual(['Widget: load']);
	expect(scriptRuns).toEqual(['payment']);
	await expectHostUntouched(page, hostHistoryLength);
});

test('an unbound fragment can be removed while it loads a new page', async ({ page }) => {
	await run(page, () => (location.href = '/unbound-fragment-navigation/payment?removed'));
	await page.evaluate(() => document.querySelector('web-fragment')!.remove());

	await expect.poll(() => fragmentContexts(page).length).toBe(1);
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
	expect(fragmentContexts(page)).toHaveLength(1);
	await expect(copy.getByRole('paragraph')).toHaveText(CART);
});

test("the Navigation API state of an unbound fragment's entries is the same as on a plain page", async ({ page }) => {
	test.skip(!(await page.evaluate(() => 'navigation' in window)), 'no Navigation API');

	/** Runs code that loads a new document in the widget, and returns the state that the page's first script sees. */
	const stateAfter = async (code: () => void) => {
		await page.evaluate(() => (window.fragmentEvents = []));
		await run(page, code);
		await expect.poll(() => fragmentEvents(page)).toEqual(['Widget: load']);
		const context = await getWidgetContext(page);
		expect(await context.evaluate(() => window.entryChanges)).toBe(0);
		return context.evaluate(() => window.initialNavigationState);
	};

	await step('reloading keeps the state, and ignores a new one', async () => {
		const update = await getWidgetContext(page);
		await update.evaluate(() => navigation.updateCurrentEntry({ state: { items: 2 } }));
		expect(await stateAfter(() => location.reload())).toEqual({ items: 2 });
		expect(await stateAfter(() => void navigation.reload({ state: { items: 3 } }))).toEqual({ items: 2 });
	});

	await step('navigate() passes its state on if the browser does that', async () => {
		// only Firefox does
		const plainPage = await page.context().newPage();
		await plainPage.goto('/');
		await plainPage.evaluate(`setTimeout(() => navigation.navigate('/?next', { state: { step: 1 } }))`);
		await plainPage.waitForURL('/?next');
		const expected = await plainPage.evaluate(() => navigation.currentEntry!.getState());
		await plainPage.close();

		const state = await stateAfter(
			() => void navigation.navigate('/unbound-fragment-navigation/payment', { state: { step: 1 } }),
		);
		expect(state).toEqual(expected);
	});

	await step('going back to a page restores its state', async () => {
		expect(await stateAfter(() => history.back())).toEqual({ items: 2 });
	});

	await step('pushState() clears it', async () => {
		const context = await getWidgetContext(page);
		await context.evaluate(() => history.pushState(null, '', '?pushed'));
		expect(await stateAfter(() => location.reload())).toBeUndefined();
	});
});

for (const [name, url, message] of [
	['of the app shell', '/?outside', /^Failed to load .*\/\?outside, because it is not served by fragment/],
	['of another fragment', '/unbound-fragment-copies/card', /^Failed to load .*\/card, because it is not served by/],
	['of another origin', 'third-party:/payment-frame.html', /navigated to a page of another origin/],
] as const) {
	test(`an unbound fragment that navigates to a page ${name} shows an error`, async ({ page }) => {
		const hostHistoryLength = await page.evaluate(() => history.length);
		const context = await getWidgetContext(page);
		await context.evaluate(async (url) => {
			const thirdPartyOrigin = await (await fetch('/third-party-origin')).text();
			setTimeout(() => (location.href = url.replace('third-party:', thirdPartyOrigin)));
		}, url);

		await expect(widget.locator('wf-document')).toHaveText(message);
		await expect.poll(() => fragmentEvents(page)).toHaveLength(1);
		expect((await fragmentEvents(page))[0].replace('Widget: ', '')).toMatch(message);
		expect(scriptRuns).toEqual([]);

		await expect(page).toHaveURL('/unbound-fragment-navigation/');
		await expect(copy.getByRole('paragraph')).toHaveText(CART);

		expect(await page.evaluate(() => history.length)).toBe(hostHistoryLength);
		await page.goBack();
		await expect(page).toHaveURL('/');
	});
}

for (const [name, navigate] of [
	['location.assign()', (url: string) => location.assign(url)],
	[
		'navigation.navigate()',
		(url: string) => {
			// A download leaves the promises pending. The next navigation rejects them, like on a plain page.
			const { committed, finished } = navigation.navigate(url);
			committed.catch(() => {});
			finished.catch(() => {});
		},
	],
] as const) {
	test(`an unbound fragment can download a file from another origin with ${name}`, async ({ page }) => {
		test.skip(
			name === 'navigation.navigate()' && !(await page.evaluate(() => 'navigation' in window)),
			'no Navigation API',
		);
		const hostHistoryLength = await page.evaluate(() => history.length);
		const context = await getWidgetContext(page);
		const url = `${await context.evaluate(async () => (await fetch('/third-party-origin')).text())}/invoice.csv`;
		await context.evaluate(() => {
			const w = window as typeof window & { navigatedTo: string[] };
			w.navigatedTo = [];
			w.navigation?.addEventListener('navigate', (event) => w.navigatedTo.push(event.destination.url));
		});

		const downloadStarted = page.waitForEvent('download');
		await context.evaluate(`setTimeout(() => (${navigate.toString()})(${JSON.stringify(url)}))`);
		const download = await downloadStarted;
		expect(download.url()).toBe(url);
		expect(await readFile(await download.path(), 'utf8')).toBe('total\n42\n');

		await step('the fragment still works, and saw the navigation once', async () => {
			await expectPage('Cart', CART);
			const hasNavigationApi = await page.evaluate(() => 'navigation' in window);
			expect(await context.evaluate(() => (window as typeof window & { navigatedTo: string[] }).navigatedTo)).toEqual(
				hasNavigationApi ? [url] : [],
			);
			expect(await fragmentEvents(page)).toEqual([]);
			expect(await page.evaluate(() => history.length)).toBe(hostHistoryLength);
		});

		await step('and can navigate to its next page', async () => {
			await run(page, () => (location.href = '/unbound-fragment-navigation/payment'));
			await expectPage('Payment', PAYMENT);
		});
	});
}

test('an unbound fragment loads the new page in place in browsers without the Navigation API', async ({ page }) => {
	await page.addInitScript(() => Reflect.deleteProperty(window, 'navigation'));
	await page.reload();
	await expect(copy.getByRole('heading')).toHaveText('Cart');
	await expect(widget.getByRole('heading')).toHaveText('Cart');
	await expect.poll(() => fragmentEvents(page)).toHaveLength(2);

	await run(page, () => (location.href = '/unbound-fragment-navigation/payment?step=1'));
	await expectPage('Payment', `${PAYMENT}?step=1`);
	await run(page, () => location.reload());
	await expect.poll(() => fragmentEvents(page)).toHaveLength(4);
	await expectPage('Payment', `${PAYMENT}?step=1`);
	await run(page, () => history.back());
	await expectPage('Cart', CART);
	await expect(page).toHaveURL('/unbound-fragment-navigation/');
	await expect(copy.getByRole('paragraph')).toHaveText(CART);
});
