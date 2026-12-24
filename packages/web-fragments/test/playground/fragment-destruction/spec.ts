import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step, describe } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		trackedObjects: WeakRef<object>[];
	}
}

describe('fragment destruction', () => {
	beforeEach(async ({ page }) => {
		await page.goto('/fragment-destruction/');

		await step('ensure the test harness app loaded', async () => {
			await expect(page).toHaveTitle('WF Playground: fragment-destruction');
			await expect(page.locator('h1')).toHaveText('WF Playground: fragment-destruction');
		});
	});

	test('DOM cleanup', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');

		await step('removing a fragment should cause its DOM and iframe to be removed from the main document', async () => {
			await page.locator('button#remove').click();
			await expect(fragments).toHaveCount(0);
		});
	});

	test('JS task cleanup', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');
		const lastMessageSpan = page.locator('p > span#lastMessage');
		await expect(lastMessageSpan).toHaveText(/hello\d+/);
		const messageBeforeDestruction = (await lastMessageSpan.textContent())!;
		// wait for a few messages to be sent
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(300);

		await step('removing a fragment should cause any scheduled tasks to stop', async () => {
			await page.locator('button#remove').click();
			await expect(lastMessageSpan).toHaveText(/hello\d+/);
			const messageAfterDestruction = (await lastMessageSpan.textContent())!;
			expect(messageBeforeDestruction < messageAfterDestruction).toBeTruthy();
			// extra wait to ensure that no timers are running any more in the background
			// eslint-disable-next-line playwright/no-wait-for-timeout
			await page.waitForTimeout(200);
			expect(messageAfterDestruction).toBe(await lastMessageSpan.textContent());
		});
	});

	test('removal while the fragment loads', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');

		// the response arrives after the fragment's iframe has loaded and the fragment was removed
		await page.route('/fragment-destruction/', async (route) => {
			if (route.request().resourceType() === 'fetch') await new Promise((resolve) => setTimeout(resolve, 400));
			await route.fallback();
		});
		const finished = page.waitForEvent('requestfinished', (request) => request.resourceType() === 'fetch');
		await page.locator('button#remove').click();
		await page.evaluate(() => {
			const fragment = document.createElement('web-fragment');
			fragment.setAttribute('fragment-id', 'fragment-destruction');
			document.body.append(fragment);
		});
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(150);
		await page.locator('button#remove').click();
		await page.requestGC();

		await finished;
		// failOnBrowserErrors() catches the errors that this could cause
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(100);
		await expect(fragments).toHaveCount(0);
	});

	test('removal while images load', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');
		await page.locator('button#remove').click();

		// the images never load
		await page.route('**/never-loads.svg*', () => {});
		await page.route('/fragment-destruction/', async (route) => {
			if (route.request().resourceType() !== 'fetch') return route.fallback();
			const html = '<h2>loading</h2><img src="/never-loads.svg?1"><img src="/never-loads.svg?2"><script>1</script>';
			await route.fulfill({ contentType: 'text/html', body: html });
		});
		const timerCount = () => page.evaluate(() => globalThis.__wfTimers.size);
		await page.evaluate(() => {
			const { setInterval, clearInterval } = window;
			const timers = (globalThis.__wfTimers = new Set());
			window.setInterval = ((...args: Parameters<typeof setInterval>) => {
				const timer = setInterval(...args);
				timers.add(timer);
				return timer;
			}) as typeof setInterval;
			// both functions stop both kinds of timers
			window.clearInterval = window.clearTimeout = (timer) => {
				timers.delete(timer);
				clearInterval(timer);
			};
			const fragment = document.createElement('web-fragment');
			fragment.setAttribute('fragment-id', 'fragment-destruction');
			document.body.append(fragment);
		});
		await expect(fragments.getByText('loading')).toBeVisible();
		await expect.poll(timerCount).toBeGreaterThan(0);

		await page.locator('button#remove').click();
		await expect.poll(timerCount).toBe(0);
	});

	test('host listener cleanup', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');
		const calls = () =>
			page.evaluate(() => ({
				...(window as unknown as { __wfListenerCalls: Record<string, number> }).__wfListenerCalls,
			}));
		const trigger = async (width: number) => {
			await page.setViewportSize({ width, height: 700 });
			await page.evaluate(async () => {
				history.pushState(null, '', '#a');
				const popped = new Promise((r) => window.addEventListener('popstate', r, { once: true }));
				history.back();
				await popped;
			});
			// eslint-disable-next-line playwright/no-wait-for-timeout
			await page.waitForTimeout(200);
		};

		await trigger(900);
		// the listeners work before removal (polling, because a browser under load can deliver events late)
		await expect.poll(async () => (await calls()).resize).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).popstate).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).resizeWithSignal).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).mediaQueryChange).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).mediaQueryAddListener).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).mediaQueryOnchange).toBeGreaterThan(0);
		await expect.poll(async () => (await calls()).animationFrame).toBeGreaterThan(1);
		expect((await calls()).resizeAbortedByApp).toBe(0);
		expect((await calls()).mediaQueryRemovedByApp).toBe(0);

		await page.locator('button#remove').click();
		await expect(fragments).toHaveCount(0);
		const afterRemoval = await calls();

		await trigger(1000);
		expect(await calls()).toEqual(afterRemoval);
	});

	const webkitKeepsIframes =
		"Playwright's WebKit keeps the window of every removed iframe alive, even without Web Fragments, so this can't pass there.";

	/** Whether garbage collection freed all objects in the page's trackedObjects. */
	async function allFreed(page: Page) {
		await page.requestGC();
		// Return only a boolean: Firefox keeps an object alive once it's been returned to Playwright.
		return page.evaluate(() => window.trackedObjects.every((ref) => ref.deref() === undefined));
	}

	/** Tracks the newest fragment on the page: its element, its iframe's window, and an element and an array it created. */
	async function trackNewestFragment(page: Page) {
		await page.evaluate(() => {
			const fragment = [...document.querySelectorAll('web-fragment')].at(-1)!;
			const iframeWindow = [...document.querySelectorAll('iframe')].at(-1)!.contentWindow as Window & {
				garbage: { gArray: WeakRef<object>; gh2: WeakRef<object> };
			};
			const { gArray, gh2 } = iframeWindow.garbage;

			window.trackedObjects ??= [];
			for (const object of [fragment, iframeWindow, gArray.deref()!, gh2.deref()!]) {
				window.trackedObjects.push(new WeakRef(object));
			}
		});
	}

	test('memory cleanup', async ({ page, browserName }) => {
		test.skip(browserName === 'webkit', webkitKeepsIframes);

		await expect(page.locator('web-fragment').getByRole('heading')).toHaveText('hello world!');
		await trackNewestFragment(page);

		await page.requestGC();
		expect(await page.evaluate(() => window.trackedObjects.map((ref) => ref.deref() !== undefined))).toEqual([
			true,
			true,
			true,
			true,
		]);

		await step('removing a fragment should cause any fragment related memory to be released', async () => {
			await page.locator('button#remove').click();
			// polling, because one garbage collection isn't always enough in Firefox, and because the callback for the next
			// animation frame is released in that frame
			await expect.poll(() => allFreed(page)).toBe(true);
		});
	});

	test('memory cleanup of many fragments', async ({ page, browserName }) => {
		test.skip(browserName === 'webkit', webkitKeepsIframes);

		const heading = page.locator('web-fragment').getByRole('heading');
		await expect(heading).toHaveText('hello world!');
		await page.locator('button#remove').click();

		await step('add and remove fragments one after another', async () => {
			for (let i = 1; i <= 10; i++) {
				await page.locator('button#add').click();
				await expect(heading).toHaveText(`hello world${i}!`);
				await trackNewestFragment(page);
				await page.locator('button#remove').click();
				await expect(heading).toHaveCount(0);
			}
		});

		expect(await page.evaluate(() => window.trackedObjects.length)).toBe(40);
		await expect.poll(() => allFreed(page)).toBe(true);
	});
});
