import { test, expect, type Page } from '@playwright/test';
const { beforeEach, describe, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		// set by index.html, and by the fragment's scripts in the fragment's context
		piercedFragmentHost?: boolean;
		fragmentScriptRan?: boolean;
		fragmentAssetRan?: boolean;
	}
}

// The scenario wraps the gateway in a Service Worker's own caching and covers both piercing modes itself,
// so it runs once, along with the rest of the pierced suite.
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	describe('service worker composition', () => {
		for (const piercing of [true, false]) {
			test(`should combine the gateway with an existing Service Worker with piercing ${piercing ? 'on' : 'off'}`, async ({
				page,
			}) => {
				await page.goto(`/service-worker-composition/${piercing ? '' : '#piercing=false'}`);
				await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);

				const fragment = page.locator('web-fragment[fragment-id="test.service-worker-composition"]');

				await step('the fragment renders, with its scripts and assets', async () => {
					await expect(fragment.getByRole('heading')).toHaveText(
						'Hello from a fragment served by a combined Service Worker!',
					);
					// polling, because a pierced fragment is visible before the page's script, which sets this, has run
					await expect.poll(() => page.evaluate(() => window.piercedFragmentHost)).toBe(piercing);
					const fragmentContext = await getFragmentContext(fragment);
					await expect.poll(() => fragmentContext.evaluate(() => window.fragmentScriptRan)).toBe(true);
					await expect.poll(() => fragmentContext.evaluate(() => window.fragmentAssetRan)).toBe(true);
				});

				await step("the page's and the fragment's requests went through the Service Worker's own caching", async () => {
					// polling, because the Service Worker writes to its caches in the background, after it responded
					await expect
						.poll(() => cachedPaths(page))
						.toEqual({
							'pages-document': expect.arrayContaining(['/service-worker-composition/']),
							'pages-iframe': expect.arrayContaining(['/service-worker-composition/']),
							assets: expect.arrayContaining(['/service-worker-composition/asset.js']),
							// The gateway fetches the html of a pierced fragment itself, so only a fragment that isn't pierced requests it.
							// It would do so before it requests its asset, so once the asset is cached, its html would be too.
							fragments: piercing ? [] : ['/service-worker-composition/'],
						});
				});

				await step('a cached page and the fragment html at the same URL are kept apart', async () => {
					// a soft navigation of the fragment requests its html at the URL of the page
					const fragmentHtml = await page.evaluate(() =>
						fetch('/service-worker-composition/', { headers: { 'x-fragment-mode': 'embedded' } }).then((r) => r.text()),
					);
					expect(fragmentHtml).toContain('Hello from a fragment served by a combined Service Worker!');
					expect(fragmentHtml).not.toContain('WF Playground: service-worker-composition');
					await expect.poll(async () => (await cachedPaths(page)).fragments).toContain('/service-worker-composition/');

					const cachedPage = await page.evaluate(async () =>
						(await (await caches.open('pages-document')).match('/service-worker-composition/'))!.text(),
					);
					expect(cachedPage).toContain('WF Playground: service-worker-composition');
					// a pierced page is cached as a whole, with its fragment
					expect(cachedPage.includes('Hello from a fragment served by a combined Service Worker!')).toBe(piercing);

					// the page, now served from the cache, still gets the app shell and its fragment
					await page.reload();
					await expect(page.getByRole('heading', { level: 1 })).toHaveText('WF Playground: service-worker-composition');
					await expect(fragment.getByRole('heading')).toHaveText(
						'Hello from a fragment served by a combined Service Worker!',
					);
				});
			});
		}
	});

/**
 * The paths of the requests in each of the Service Worker's caches.
 */
function cachedPaths(page: Page): Promise<Record<string, string[]>> {
	return page.evaluate(async () => {
		const result: Record<string, string[]> = {};
		for (const name of ['pages-document', 'pages-iframe', 'fragments', 'assets']) {
			result[name] = (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname);
		}
		return result;
	});
}

/**
 * Whether a Service Worker controls the page. The page reloads once its Service Worker is ready, which can destroy
 * the page's context while this runs, so that counts as not yet.
 */
function isControlledByServiceWorker(page: Page): Promise<boolean> {
	return page.evaluate(() => !!navigator.serviceWorker.controller).catch(() => false);
}
