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

// The scenario combines the gateway with a Service Worker's own caching and covers both piercing modes itself,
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

				const fragment = page.locator('web-fragment[fragment-id="service-worker-composition"]');

				await step('the fragment renders, with its scripts and assets', async () => {
					await expect(fragment.getByRole('heading')).toHaveText(
						'Hello from a fragment served by a combined Service Worker!',
					);
					expect(await page.evaluate(() => window.piercedFragmentHost)).toBe(piercing);
					const fragmentContext = await getFragmentContext(fragment);
					expect(await fragmentContext.evaluate(() => window.fragmentScriptRan)).toBe(true);
					await expect.poll(() => fragmentContext.evaluate(() => window.fragmentAssetRan)).toBe(true);
				});

				await step(
					"the app shell's and the fragment's requests went through the Service Worker's own caching",
					async () => {
						const cached = await page.evaluate(async () => {
							const paths = async (cacheName: string) =>
								(await (await caches.open(cacheName)).keys()).map((request) => new URL(request.url).pathname);
							return { app: await paths('app'), fragments: await paths('fragments') };
						});
						expect(cached.app).toContain('/service-worker-composition/');
						expect(cached.fragments).toContain('/service-worker-composition/asset.js');
						// a fragment fetched with piercing off, or pierced into the page, is cached apart from the app shell
						expect(cached.fragments).toContain('/service-worker-composition/');
					},
				);
			});
		}
	});

/**
 * Whether a Service Worker controls the page. The page reloads once its Service Worker is ready, which can destroy
 * the page's context while this runs, so that counts as not yet.
 */
function isControlledByServiceWorker(page: Page): Promise<boolean> {
	return page.evaluate(() => !!navigator.serviceWorker.controller).catch(() => false);
}
