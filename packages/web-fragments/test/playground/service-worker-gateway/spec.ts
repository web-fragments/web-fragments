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

// The scenario runs the gateway in a Service Worker and covers both piercing modes itself,
// so it runs once, along with the rest of the pierced suite.
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	describe('service worker gateway', () => {
		for (const piercing of [true, false]) {
			test(`should serve the fragment from a Service Worker gateway with piercing ${piercing ? 'on' : 'off'}`, async ({
				page,
			}) => {
				await step('the page registers the Service Worker and reloads once it controls the page', async () => {
					await page.goto(`/service-worker-gateway/${piercing ? '' : '#piercing=false'}`);
					await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);
				});

				const fragment = page.locator('web-fragment[fragment-id="service-worker-gateway"]');

				await step('the fragment renders', async () => {
					await expect(fragment.getByRole('heading')).toHaveText(
						'Hello from a fragment served by a Service Worker gateway!',
					);
				});

				await step(
					`the Service Worker ${piercing ? 'pierced' : "didn't pierce"} the fragment into the page`,
					async () => {
						// a pierced fragment comes with the page's html, as a <web-fragment-host> in the <web-fragment>
						// polling, because a pierced fragment is visible before the page's script, which sets this, has run
						await expect.poll(() => page.evaluate(() => window.piercedFragmentHost)).toBe(piercing);
					},
				);

				await step("the fragment's scripts run in its reframed context", async () => {
					const fragmentContext = await getFragmentContext(fragment);
					await expect.poll(() => fragmentContext.evaluate(() => window.fragmentScriptRan)).toBe(true);
					await expect.poll(() => fragmentContext.evaluate(() => window.fragmentAssetRan)).toBe(true);
					await expect(fragment.locator('#fragment-location')).toHaveText('/service-worker-gateway/');
				});
			});
		}

		test('should serve a pierced fragment from a Service Worker bundled as a classic script', async ({ page }) => {
			// a smoke test: the classic bundle is built only by vite build, see vite.config.ts
			test.skip(!!process.env.VSCODE_CWD, 'the dev server serves no classic bundle');
			await page.goto('/service-worker-gateway/#classic');
			await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);

			expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toMatch(
				/\/sw-classic\.js\?classic$/,
			);
			const fragment = page.locator('web-fragment[fragment-id="service-worker-gateway"]');
			await expect(fragment.getByRole('heading')).toHaveText(
				'Hello from a fragment served by a Service Worker gateway!',
			);
			// piercing rewrites the page's html with the gateway's WebAssembly HTML rewriter
			// polling, because a pierced fragment is visible before the page's script, which sets this, has run
			await expect.poll(() => page.evaluate(() => window.piercedFragmentHost)).toBe(true);
		});

		test("should drop the fragment endpoint's reserved x-web-fragment headers", async ({ page }) => {
			await page.goto('/service-worker-gateway/');
			await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);

			// a soft navigation request, like the one <web-fragment> makes, to the endpoint that sends these headers
			const headers = await page.evaluate(async () => {
				const response = await fetch('/service-worker-gateway/', {
					headers: { 'x-fragment-mode': 'embedded', 'x-web-fragment-id': 'service-worker-gateway' },
				});
				return { id: response.headers.get('x-web-fragment-id'), foo: response.headers.get('x-web-fragment-foo') };
			});
			expect(headers).toEqual({ id: 'service-worker-gateway', foo: null });
		});

		test('should tell the client that the fragment endpoint redirected', async ({ page }) => {
			await page.goto('/service-worker-gateway/');
			await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);

			await step('an unbound fragment whose endpoint redirects follows the redirect', async () => {
				// the Service Worker follows the redirect, and must still hand the client a redirect, so that reframed
				// updates the fragment's location (see fragment-redirects)
				await page.evaluate(() => {
					const redirectedFragment = document.createElement('web-fragment');
					redirectedFragment.setAttribute('fragment-id', 'service-worker-gateway');
					redirectedFragment.setAttribute('src', '/service-worker-gateway/redirect-in');
					document.body.append(redirectedFragment);
				});
				const fragment = page.locator('web-fragment[src="/service-worker-gateway/redirect-in"]');
				await expect(fragment.locator('#fragment-location')).toHaveText('/service-worker-gateway/redirected');
			});
		});
	});

/**
 * Whether a Service Worker controls the page. The page reloads once its Service Worker is ready, which can destroy
 * the page's context while this runs, so that counts as not yet.
 */
function isControlledByServiceWorker(page: Page): Promise<boolean> {
	return page.evaluate(() => !!navigator.serviceWorker.controller).catch(() => false);
}
