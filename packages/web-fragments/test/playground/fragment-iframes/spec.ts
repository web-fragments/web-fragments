import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('fragment iframes', async ({ page }) => {
	const iframeRequests: string[] = [];
	page.on('request', (request) => {
		if (request.resourceType() === 'document' && request.frame() !== page.mainFrame()) {
			iframeRequests.push(new URL(request.url()).pathname + new URL(request.url()).search);
		}
	});

	await page.goto('/fragment-iframes/');
	await expect(page).toHaveTitle('WF Playground: fragment-iframes');

	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');

	await step('fragment renders', async () => {
		await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	});

	await step("reframed's own iframe gets the stub, and the fragment doesn't see the marker in its url", async () => {
		expect(iframeRequests).toContain('/fragment-iframes/?__wf=reframed');
		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate(() => location.href)).toBe(page.url());
		await expect(fragment.locator('#fragmentSearch')).toHaveText('');
		expect(page.url()).not.toContain('__wf');
	});

	await step("an iframe in the fragment's html loads the page from the fragment's route", async () => {
		const staticIframe = fragment.locator('iframe#staticIframe').contentFrame();
		await expect(staticIframe.getByRole('heading')).toHaveText('embedded page');
		await expect(staticIframe.locator('#embeddedSearch')).toHaveText('?from=static');
	});

	await step('an iframe that the fragment inserts loads the page from the fragment route', async () => {
		await fragment.locator('button#addIframe').click();
		const dynamicIframe = fragment.locator('iframe#dynamicIframe').contentFrame();
		await expect(dynamicIframe.getByRole('heading')).toHaveText('embedded page');
		await expect(dynamicIframe.locator('#embeddedSearch')).toHaveText('?from=dynamic');
	});

	await step("the fragment's scripts ran once", async () => {
		expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
	});
});

test("a reload of the fragment doesn't run the fragment's scripts in reframed's iframe", async ({ page }) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');

	// let the fragment's iframe finish loading, because the reload would abort its request
	await expect(fragment.locator('iframe#staticIframe').contentFrame().getByRole('heading')).toHaveText('embedded page');

	// a bound fragment reloads the whole page
	const reloaded = page.waitForEvent('load');
	await fragment.locator('button#reload').click();
	await reloaded;

	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	expect(page.url()).not.toContain('__wf');
	// once before the reload and once after it, but never in reframed's hidden iframe, which only gets the stub
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('2');
});

test('a fragment can download a blob by navigating to its url', async ({ page, browserName }) => {
	// Playwright's WebKit opens the blob as a document, without Web Fragments too
	test.skip(browserName === 'webkit', "Playwright's WebKit doesn't download blobs that a page navigates to");

	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const url = page.url();

	await step('the file is downloaded', async () => {
		const downloadStarted = page.waitForEvent('download');
		await fragment.locator('button#downloadBlob').click();
		const download = await downloadStarted;
		expect(download.url()).toMatch(/^blob:/);
		expect(download.url()).not.toContain('__wf');
		expect(await readFile(await download.path(), 'utf8')).toBe('hello');
	});

	await step('the fragment still works', async () => {
		await fragment.locator('button#increment').click();
		await expect(fragment.locator('#count')).toHaveText('1');
		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate(() => location.href)).toBe(url);
		expect(page.url()).toBe(url);
		expect(url).not.toContain('__wf');
		expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
	});
});

for (const registration of ['addEventListener', 'onnavigate'] as const) {
	test(`a fragment's router can intercept navigations with navigation.${registration}`, async ({ page }) => {
		await page.goto('/fragment-iframes/');
		const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
		await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
		const fragmentContext = await getFragmentContext(fragment);

		test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

		const result = await fragmentContext.evaluate(async (registration) => {
			const navigatedTo: string[] = [];
			const router = (event: NavigateEvent) => {
				navigatedTo.push(event.destination.url);
				if (event.canIntercept && !event.hashChange) event.intercept({ handler: async () => {} });
			};
			if (registration === 'onnavigate') {
				navigation.onnavigate = router;
			} else {
				navigation.addEventListener('navigate', router);
			}

			let error: string | null = null;
			try {
				await navigation.navigate('/fragment-iframes/next', { state: { from: 'test' } }).finished;
			} catch (e) {
				error = String(e);
			}
			return { error, navigatedTo, href: location.href, state: navigation.currentEntry!.getState() };
		}, registration);

		const next = new URL('/fragment-iframes/next', page.url()).href;
		expect(result).toEqual({ error: null, navigatedTo: [next], href: next, state: { from: 'test' } });
		expect(page.url()).not.toContain('__wf');
		// the navigation stayed in the same document, so nothing was reloaded
		expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
	});
}

test("a fragment's navigate listeners don't see the marker of a navigation they leave to the browser", async ({
	page,
}) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

	await fragmentContext.evaluate(() => {
		navigation.addEventListener('navigate', (event) => {
			const navigatedTo = JSON.parse(sessionStorage.getItem('navigatedTo') ?? '[]');
			sessionStorage.setItem('navigatedTo', JSON.stringify([...navigatedTo, event.destination.url]));
		});
	});

	// let the fragment's iframe finish loading, because the reload would abort its request
	await expect(fragment.locator('iframe#staticIframe').contentFrame().getByRole('heading')).toHaveText('embedded page');

	const url = page.url();
	const reloaded = page.waitForEvent('load');
	await fragment.locator('button#reload').click();
	await reloaded;

	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('navigatedTo')!))).toEqual([url]);
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('2');
});

test("a fragment's router can intercept navigations with a listener added while another navigation is dispatched", async ({
	page,
}) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

	const href = await fragmentContext.evaluate(async () => {
		navigation.addEventListener(
			'navigate',
			(event) => {
				navigation.addEventListener('navigate', (event) => event.intercept());
				// the rest of the dispatch, including reframed's own listener, doesn't get to see this navigation
				event.stopImmediatePropagation();
				event.preventDefault();
			},
			{ once: true },
		);
		const cancelled = navigation.navigate('/fragment-iframes/cancelled');
		await Promise.allSettled([cancelled.committed, cancelled.finished]);
		await navigation.navigate('/fragment-iframes/next').finished;
		return location.href;
	});

	expect(href).toBe(new URL('/fragment-iframes/next', page.url()).href);
	expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
});

test("a fragment doesn't notice that reframed marks a navigation that it leaves to the browser", async ({ page }) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

	// let the fragment's iframe finish loading, because the navigation would abort its request
	await expect(fragment.locator('iframe#staticIframe').contentFrame().getByRole('heading')).toHaveText('embedded page');

	const result = await fragmentContext.evaluate(() => {
		const events: Event[] = [];
		navigation.addEventListener('navigate', (event) => events.push(event));
		navigation.addEventListener('navigateerror', (event) => events.push(event));
		location.href = '/fragment-iframes/?next';
		return events.map(({ type, defaultPrevented }) => ({ type, defaultPrevented }));
	});

	expect(result).toEqual([{ type: 'navigate', defaultPrevented: false }]);
	await page.waitForURL(/\/fragment-iframes\/\?next$/);
});

test('navigation.activation.entry of a fragment is the current history entry', async ({ page }) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => !!window.navigation?.activation)), 'no navigation.activation');

	const { isCurrentEntry, url } = await fragmentContext.evaluate(() => ({
		isCurrentEntry: navigation.activation!.entry === navigation.currentEntry,
		url: navigation.activation!.entry.url,
	}));
	expect(isCurrentEntry).toBe(true);
	expect(url).toBe(page.url());
});

for (const [name, navigate, destination, embeddedPages] of [
	['navigate()', () => navigation.navigate('/fragment-iframes/?next'), '/fragment-iframes/?next', []],
	[
		"navigate() with history: 'replace'",
		() => navigation.navigate('/fragment-iframes/?next', { history: 'replace' }),
		'/fragment-iframes/?next',
		[],
	],
	['reload()', () => navigation.reload(), '/fragment-iframes/', ['embedded page']],
] as const) {
	test(`the promises of navigation.${name} stay pending while a fragment leaves its document`, async ({ page }) => {
		const settled: string[] = [];
		page.on('console', (message) => {
			if (message.text().startsWith('settled: ')) settled.push(message.text());
		});

		await page.goto('/fragment-iframes/');
		const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
		await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
		const fragmentContext = await getFragmentContext(fragment);

		test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

		// let the fragment's iframe finish loading, because the navigation would abort its request
		await expect(fragment.locator('iframe#staticIframe').contentFrame().getByRole('heading')).toHaveText(
			'embedded page',
		);

		await page.evaluate(() => Object.assign(window, { isFirstPage: true }));

		// Hold the destination back, so that the fragment is still there to see its promises settle.
		const { promise: released, resolve: release } = Promise.withResolvers<void>();
		await page.route('**/fragment-iframes/?*', async (route) => {
			await released;
			await route.continue();
		});

		await fragmentContext.evaluate(() => {
			Object.assign(window, {
				report: ({ committed, finished }: NavigationResult) => {
					committed!.then(
						() => console.log('settled: committed resolved'),
						(error) => console.log(`settled: committed rejected with ${error}`),
					);
					finished!.then(
						() => console.log('settled: finished resolved'),
						(error) => console.log(`settled: finished rejected with ${error}`),
					);
				},
			});
		});
		const belongsToFragment = await fragmentContext.evaluate(`{
			const result = (${navigate.toString()})();
			report(result);
			result.committed instanceof Promise && result.finished instanceof Promise;
		}`);
		expect(belongsToFragment).toBe(true);
		// a rejection would be reported in a microtask, long before this timer
		await fragmentContext.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
		expect(settled).toEqual([]);

		// a bound fragment navigates the whole page, and goes away with it
		const loaded = page.waitForEvent('load');
		release();
		await loaded;
		await expect(page).toHaveURL(destination);
		expect(await page.evaluate(() => 'isFirstPage' in window)).toBe(false);
		expect(settled).toEqual([]);

		// Let the new page's fragment finish loading too, because the end of the test would abort its request. The server
		// of the playground doesn't return the fragment's page, which has the iframe, for a url with a query.
		await expect(fragment.locator('iframe#staticIframe').contentFrame().getByRole('heading')).toHaveText(embeddedPages);
	});
}

test("navigation.navigate() of a fragment still rejects when the fragment's own code cancels the navigation", async ({
	page,
}) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

	const errors = await fragmentContext.evaluate(async () => {
		const getErrors = async ({ committed, finished }: NavigationResult) =>
			(await Promise.allSettled([committed, finished])).map((result) =>
				result.status === 'rejected' ? (result.reason as Error).name : result.status,
			);

		navigation.addEventListener('navigate', (event) => event.preventDefault(), { once: true });
		const prevented = await getErrors(navigation.navigate('/fragment-iframes/?next'));

		// a listener starts another navigation, which replaces the first one before it's restarted with the marker
		navigation.addEventListener(
			'navigate',
			() => {
				navigation.addEventListener('navigate', (event) => event.intercept(), { once: true });
				navigation.navigate('/fragment-iframes/second');
			},
			{ once: true },
		);
		const superseded = await getErrors(navigation.navigate('/fragment-iframes/first'));

		return { prevented, superseded, invalidUrl: await getErrors(navigation.navigate('https://')) };
	});

	expect(errors).toEqual({
		prevented: ['AbortError', 'AbortError'],
		superseded: ['AbortError', 'AbortError'],
		invalidUrl: ['SyntaxError', 'SyntaxError'],
	});
	expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
});

test('a fragment can patch navigation.navigate()', async ({ page }) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	const fragmentContext = await getFragmentContext(fragment);

	test.skip(!(await fragmentContext.evaluate(() => 'navigation' in window)), 'no Navigation API');

	const urls = await fragmentContext.evaluate(async () => {
		const urls: unknown[] = [];
		const { navigate } = Navigation.prototype;
		Navigation.prototype.navigate = function (url, options) {
			urls.push(url);
			return navigate.call(this, url, options);
		};
		await navigation.navigate('#patched').finished;
		return urls;
	});

	expect(urls).toEqual(['#patched']);
	expect(
		await page.evaluate(() => 'navigation' in window && /\[native code\]/.test(String(Navigation.prototype.navigate))),
	).toBe(true);
});
