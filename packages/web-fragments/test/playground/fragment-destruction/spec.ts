import { randomUUID } from 'node:crypto';
import { test, expect, type Page, type Route } from '@playwright/test';
const { beforeEach, step, describe } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		trackedObjects: WeakRef<object>[];
		__wfEvents?: Record<string, string[]>;
		__wfFetchSignals?: Record<string, AbortSignal | null | undefined>;
		__wfOnFragmentLoad?: (id: string) => void;
		__wfLoadedFragments?: string[];
	}
}

/** Inserts a `<web-fragment>` with this id that loads the url, and records its load and error events. */
function insertFragment(page: Page, id: string, src: string) {
	return page.evaluate(
		([id, src]) => {
			const fragment = document.createElement('web-fragment');
			fragment.id = id;
			fragment.setAttribute('fragment-id', 'test.fragment-destruction');
			fragment.setAttribute('src', src);
			const events: string[] = ((window.__wfEvents ??= {})[id] = []);
			for (const type of ['load', 'error']) fragment.addEventListener(type, () => events.push(type));
			document.body.append(fragment);
		},
		[id, src],
	);
}

/** The load and error events that an element of insertFragment() has fired so far. */
function getFragmentEvents(page: Page, id: string) {
	return page.evaluate((id) => window.__wfEvents?.[id], id);
}

/**
 * Tells the slow responses of this worker's tests from those of another worker, which runs the same tests with the same
 * ids in another browser at the same time. Each worker loads this file, and runs one test at a time.
 */
const RUN = randomUUID();

/**
 * A `<web-fragment>` whose html the server holds back until the test releases it, see serveSlowFragment() in
 * vite.config.ts. The parser of the fragment waits for a script, `blocking.js`, in the first half of the html.
 */
function slowFragment(page: Page, id: string, params = '') {
	const ask = async (what: 'state' | 'release') =>
		(await page.request.get(`/fragment-destruction/slow-${what}?id=${id}&run=${RUN}`)).text();
	return {
		element: page.locator(`web-fragment#${id}`),
		insert: () => insertFragment(page, id, `/fragment-destruction/slow?id=${id}${params}&run=${RUN}`),
		remove: () => page.evaluate((id) => document.getElementById(id)!.remove(), id),
		/** `held` while the browser waits for the response, `closed` once it gave the request up, or `released` */
		state: () => ask('state'),
		release: () => ask('release'),
		events: () => getFragmentEvents(page, id),
		/** The signal that the request for the html was made with, as `fetch(url, { signal })`. */
		fetchSignal: () =>
			page.evaluate((id) => {
				const signal = window.__wfFetchSignals?.[id];
				if (!signal) return null;
				const { aborted, reason } = signal;
				return { aborted, reason: reason instanceof DOMException ? reason.name : typeof reason };
			}, id),
	};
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

		// the response is held back until the fragment's iframe has loaded and the fragment was removed
		const { promise: removed, resolve: letTheRequestGoOn } = Promise.withResolvers<void>();
		await page.route('/fragment-destruction/', async (route) => {
			if (route.request().resourceType() === 'fetch') await removed;
			await route.fallback();
		});
		const requested = page.waitForRequest((request) => request.resourceType() === 'fetch');
		// the removal aborts the request
		const aborted = page.waitForEvent('requestfailed', (request) => request.resourceType() === 'fetch');
		await page.locator('button#remove').click();
		await page.evaluate(() => {
			const fragment = document.createElement('web-fragment');
			fragment.setAttribute('fragment-id', 'test.fragment-destruction');
			document.body.append(fragment);
		});
		// The request has to be on its way when the fragment is removed: one that wasn't made yet is never made, and then
		// there is nothing to abort.
		await requested;
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(150);
		await page.locator('button#remove').click();
		await page.requestGC();
		letTheRequestGoOn();

		await aborted;
		// failOnBrowserErrors() catches the errors that this could cause
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(400);
		await expect(fragments).toHaveCount(0);
	});

	test('removal ends the request for the html', async ({ page }) => {
		const expectSoftly = expect.configure({ soft: true });
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');

		// the script that each fragment's parser waits for
		const blockingScripts: Route[] = [];
		await page.route('**/fragment-destruction/blocking.js', (route) => void blockingScripts.push(route));
		// the ids of the fragments whose image, which is in the second half of the html, was requested
		const lateImages = new Set<string>();
		page.on('request', (request) => {
			const { pathname, searchParams } = new URL(request.url());
			if (pathname === '/favicon.ico' && searchParams.has('late')) lateImages.add(searchParams.get('late')!);
		});
		await page.evaluate(() => {
			const { fetch } = window;
			const signals: Window['__wfFetchSignals'] = (window.__wfFetchSignals = {});
			window.fetch = (input, init) => {
				const id = new URL(input instanceof Request ? input.url : input, location.href).searchParams.get('id');
				if (id) signals[id] = init?.signal;
				return fetch(input, init);
			};
		});

		const removedEarly = slowFragment(page, 'removed-early', '&hold=headers&status=500');
		const removedMidway = slowFragment(page, 'removed-midway');

		await step('a fragment is removed before its response starts, and another in the middle of it', async () => {
			await removedEarly.insert();
			await expect.poll(removedEarly.state).toBe('held');
			await removedEarly.remove();

			await removedMidway.insert();
			await expect(removedMidway.element.getByRole('heading')).toHaveText('loading');
			await expect.poll(() => blockingScripts.length).toBe(1);
			await removedMidway.remove();
		});

		await step('the browser gives both requests up', async () => {
			await expectSoftly.poll(removedEarly.state, { timeout: 2000 }).toBe('closed');
			await expectSoftly.poll(removedMidway.state, { timeout: 2000 }).toBe('closed');
			// the server would send the rest now
			await removedEarly.release();
			await removedMidway.release();
		});

		// Fragments that stay get the same responses after those, so by the time that they have loaded, the responses
		// above would have had their effect too.
		await step('control: a fragment that stays gets the rest of its html, and loads', async () => {
			const kept = slowFragment(page, 'kept');
			await kept.insert();
			await expect(kept.element.getByRole('heading')).toHaveText('loading');
			await expect.poll(() => blockingScripts.length).toBe(2);
			expect(await kept.state()).toBe('held');
			await kept.release();
			// it's preloaded while the parser waits for the script
			await expect.poll(() => [...lateImages]).toContain('kept');
			await blockingScripts[1].fulfill({ contentType: 'text/javascript', body: '' });
			await expect(kept.element.getByRole('heading')).toHaveText(['loading', 'loaded']);
			await expect.poll(kept.events).toEqual(['load']);
			expectSoftly(await kept.fetchSignal()).toEqual({ aborted: false, reason: 'undefined' });
		});

		await step('control: a fragment that stays reports a response that failed', async () => {
			const failed = slowFragment(page, 'failed', '&hold=headers&status=500');
			await failed.insert();
			await expect.poll(failed.state).toBe('held');
			await failed.release();
			await expect.poll(failed.events).toEqual(['error']);
		});

		await step('nothing of the removed fragments is requested, and they fire no load or error event', async () => {
			expectSoftly([...lateImages]).toEqual(['kept']);
			expectSoftly(await removedEarly.events()).toEqual([]);
			expectSoftly(await removedMidway.events()).toEqual([]);
		});

		await step('the requests were aborted with an AbortError', async () => {
			// The signal is an option of the call: WebKit loses the one of a Request object.
			expectSoftly(await removedEarly.fetchSignal()).toEqual({ aborted: true, reason: 'AbortError' });
			expectSoftly(await removedMidway.fetchSignal()).toEqual({ aborted: true, reason: 'AbortError' });
			// One exception for all fragments: in Chromium the stack data of one that is created at the removal keeps the
			// fragments that were removed in the same loop in memory for as long as one of them leaks.
			const sameReason = await page.evaluate(() => {
				const [early, midway] = ['removed-early', 'removed-midway'].map((id) => window.__wfFetchSignals?.[id]?.reason);
				return early instanceof DOMException && early === midway;
			});
			expectSoftly(sameReason).toBe(true);
		});
	});

	// A task after the load event of a fragment the library fires `pageshow`, if the browser didn't, and it needs the
	// fragment's window for that. Whether it comes to that depends on when the requests of the page are answered. In
	// Chromium it does in both tests as soon as a test intercepts requests, which the route for the second fragment does:
	// without the route, the first test doesn't notice a library that fires `pageshow` for a fragment that is gone.
	for (const [title, params] of [
		['removal at the time of the load event', ''],
		['removal at the time of the load event of a fragment that does nothing else', '&minimal'],
	]) {
		test(title, async ({ page }) => {
			const fragments = page.locator('web-fragment');
			await expect(fragments.getByRole('heading')).toHaveText('hello world!');

			// the second fragment: its html arrives in one piece, and it has nothing but a load listener
			await page.route(/\/fragment-destruction\/fragment\?counter=\w+&minimal$/, (route) => {
				const request = route.request();
				const counter = new URL(request.url()).searchParams.get('counter');
				const script = `addEventListener('load', () => parent.__wfOnFragmentLoad('${counter}'))`;
				return request.resourceType() === 'fetch'
					? route.fulfill({ contentType: 'text/html', body: `<h2>hello</h2><script>${script}</script>` })
					: route.fallback();
			});

			// The fragment tells the app shell that it has loaded, in a listener of its own window's load event, and the app
			// shell removes its element right away. The load event of the element would follow.
			await page.evaluate(() => {
				const loaded: string[] = (window.__wfLoadedFragments = []);
				window.__wfOnFragmentLoad = (id) => {
					loaded.push(id);
					if (id === 'removed') document.getElementById(id)!.remove();
				};
			});
			await insertFragment(page, 'removed', `/fragment-destruction/fragment?counter=removed${params}`);
			await expect.poll(() => page.evaluate(() => window.__wfLoadedFragments)).toEqual(['removed']);
			await expect(page.locator('web-fragment#removed')).toHaveCount(0);

			// control: a fragment that stays fires load, and by then the one above would have too
			await insertFragment(page, 'kept', `/fragment-destruction/fragment?counter=kept${params}`);
			await expect.poll(() => getFragmentEvents(page, 'kept')).toEqual(['load']);
			await expect.poll(() => page.evaluate(() => window.__wfLoadedFragments)).toEqual(['removed', 'kept']);

			// an error of what the library does after the load event fails the test, see failOnBrowserErrors()
			expect(await getFragmentEvents(page, 'removed')).toEqual([]);
		});
	}

	test('removed fragments leave the connections to the server to the app shell', async ({ page }) => {
		const fragments = page.locator('web-fragment');
		await expect(fragments.getByRole('heading')).toHaveText('hello world!');

		// Browsers open at most six HTTP/1.1 connections to a server, and each of these responses would hold one.
		for (let round = 0; round < 8; round++) {
			const fragment = slowFragment(page, `hanging-${round}`, '&hold=headers');
			const requested = page.waitForRequest((request) => request.url().includes(`slow?id=hanging-${round}&`));
			await fragment.insert();
			await requested;
			await fragment.remove();
		}

		const answer = await page.evaluate(() =>
			Promise.race([
				fetch('/favicon.ico?app-shell').then((response) => `status ${response.status}`),
				new Promise((resolve) => setTimeout(() => resolve('no answer in 3 seconds'), 3000)),
			]),
		);
		expect(answer).toBe('status 200');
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
			fragment.setAttribute('fragment-id', 'test.fragment-destruction');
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
