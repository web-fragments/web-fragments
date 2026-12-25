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

for (const registration of ['addEventListener', 'onnavigate'] as const) {
	test(`a fragment's router can intercept navigations with navigation.${registration}`, async ({ page }) => {
		await page.goto('/fragment-iframes/');
		const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
		await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
		const fragmentContext = await getFragmentContext(fragment);

		// eslint-disable-next-line playwright/no-skipped-test -- needs the Navigation API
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

	// eslint-disable-next-line playwright/no-skipped-test -- needs the Navigation API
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

	// eslint-disable-next-line playwright/no-skipped-test -- needs the Navigation API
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
