import { test, expect } from '@playwright/test';
const { beforeEach, step, describe } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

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
			expect(await fragments.count()).toBe(0);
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
		expect(await fragments.count()).toBe(0);
		const afterRemoval = await calls();

		await trigger(1000);
		expect(await calls()).toEqual(afterRemoval);
	});

	test('memory cleanup', async ({ page, browserName }) => {
		// eslint-disable-next-line playwright/no-skipped-test
		test.skip(
			browserName === 'webkit' || browserName === 'firefox',
			`Fails on webkit and firefox but it's unclear why.
			 Manual testing doesn't show any memory leaks.`,
		);

		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');

		await page.evaluate(() => {
			const garbage = document.querySelector('iframe[name="wf:fragment-destruction"]')?.contentWindow?.garbage;
			if (!garbage) throw new Error('garbage not found');

			globalThis.garbageArrayWeakRef = new WeakRef(garbage.gArray);
			globalThis.garbageH2WeakRef = new WeakRef(garbage.gh2);
		});

		await page.requestGC();
		expect(await page.evaluate(() => globalThis.garbageArrayWeakRef.deref())).toBeDefined();
		expect(await page.evaluate(() => globalThis.garbageH2WeakRef.deref())).toBeDefined();

		await step('removing a fragment should cause any fragment related memory to be released', async () => {
			await page.locator('button#remove').click();
			// the callback for the next animation frame is released in that frame
			await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
			await page.requestGC();
			expect(await page.evaluate(() => globalThis.garbageArrayWeakRef.deref())).toBeUndefined();
			expect(await page.evaluate(() => globalThis.garbageH2WeakRef.deref())).toBeUndefined();
		});
	});

	// TODO: This test is failing because performance.memory.totalJSHeapSize isn't available in webkit and firefox.
	// 		   Additionally chrome running under playwright doesn't change the totalJSHeapSize value during the test.
	//
	// As of 2025-01-26 running this test manually across all browsers against `pnpm preview` doesn't indicate any memory leaks.
	// This was measured by clearing console, forcing GC, and taking heap snapshots via devtools of all three browsers.
	//
	// An alternative way to measure memory might be to monitor the memory usage of the browser process started
	// by playwright, but it's unclear how precise and reliable that would be. More exploration needed.
	test.fail('memory cleanup stress test', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');
		const memoryUsageSpan = page.locator('span#memoryUsage');
		await expect(memoryUsageSpan).toHaveText(/\d+/);
		const getMemoryUsage = async () => Number.parseInt((await memoryUsageSpan.textContent()) ?? '0');

		const initialMemoryUsage = await getMemoryUsage();
		expect(initialMemoryUsage).toBeGreaterThan(0);

		let peakMemoryUsage;

		await step('adding lots of fragments should cause the memory to go up', async () => {
			for (let i = 0; i < 10; i++) {
				await page.locator('button#add').click();
			}

			await page.requestGC();
			peakMemoryUsage = await getMemoryUsage();
			expect(peakMemoryUsage).toBeGreaterThan(0);

			// TODO: this fails because the result is always 1, peakMemoryUsage and initialMemoryUsage are the same
			expect(peakMemoryUsage / initialMemoryUsage).toBeCloseTo(10, 0);
		});

		await step('adding lots of fragments should cause the memory to go up', async () => {
			for (let i = 0; i < 10; i++) {
				await page.locator('button#remove').click();
			}
			await page.requestGC();
			const finalMemoryUsage = await getMemoryUsage();
			expect(finalMemoryUsage / initialMemoryUsage).toBeCloseTo(1, 0);
		});
	});
});
