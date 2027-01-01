import { test, expect, Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

const recommendationsUrl = '**/fragment-load-events/fragment?widget=recommendations';

test('load event tells the app that a fragment is ready', async ({ page }) => {
	await recordFragmentStateOnLoad(page);
	await page.goto('/fragment-load-events/');

	const product = page.getByRole('region', { name: 'Product' });
	const recommendations = page.getByRole('region', { name: 'Recommendations' });

	await step('both fragments load and the app hides its loading indicators', async () => {
		await expect(product).toHaveAttribute('aria-busy', 'false');
		await expect(product.getByRole('heading')).toHaveText('Product details');
		await expect(product.getByText('Loading product…')).toBeHidden();

		await expect(recommendations).toHaveAttribute('aria-busy', 'false');
		await expect(recommendations.getByRole('heading')).toHaveText('Recommended for you');
		await expect(recommendations.getByText('Loading recommendations…')).toBeHidden();
	});

	await step('load fires once per fragment and no error is reported', async () => {
		expect(await page.evaluate(() => window.fragmentEvents)).toEqual(
			expect.arrayContaining([
				{ fragmentId: 'test.fragment-load-events', type: 'load' },
				{ fragmentId: 'test.recommendations', type: 'load' },
			]),
		);
		expect(await page.evaluate(() => window.fragmentEvents.length)).toBe(2);
		expect(await page.evaluate(() => window.reportedErrors.length)).toBe(0);
	});

	await step('load fires after the fragment loaded and is displayed in <web-fragment>', async () => {
		expect(await page.evaluate(() => window.fragmentStateOnLoad)).toEqual({
			'test.fragment-load-events': { readyState: 'complete', status: 'window loaded', displayed: true },
			'test.recommendations': { readyState: 'complete', status: 'window loaded', displayed: true },
		});
	});
});

test('error event lets the app show a fallback and retry when the fragment server fails', async ({ page }) => {
	// The first request for the recommendations fragment fails with HTTP 503, the retry succeeds.
	let attempts = 0;
	await page.route(recommendationsUrl, (route) => {
		if (route.request().resourceType() !== 'fetch' || attempts++ > 0) return route.fallback();
		return route.fulfill({ status: 503, contentType: 'text/html', body: 'Service Unavailable' });
	});

	await page.goto('/fragment-load-events/');

	const product = page.getByRole('region', { name: 'Product' });
	const recommendations = page.getByRole('region', { name: 'Recommendations' });

	await step('the app shows its error message instead of the failed fragment', async () => {
		await expect(recommendations.getByRole('alert')).toContainText(
			"Sorry, recommendations can't be shown right now. " +
				'Failed to fetch fragment from /fragment-load-events/fragment?widget=recommendations (HTTP Status = 503)',
		);
		await expect(recommendations).toHaveAttribute('aria-busy', 'false');
		await expect(recommendations.locator('web-fragment')).toBeHidden();
		expect(await page.evaluate(() => window.reportedErrors.map((error) => error.name))).toEqual(['Error']);
	});

	await step('other fragments are not affected', async () => {
		await expect(product.getByRole('heading')).toHaveText('Product details');
		await expect(product.getByRole('alert')).toBeHidden();
	});

	await step('retrying replaces the failed fragment with one that loads', async () => {
		await recommendations.getByRole('button', { name: 'Try again' }).click();
		await expect(recommendations.getByRole('heading')).toHaveText('Recommended for you');
		await expect(recommendations.getByRole('alert')).toBeHidden();
		await expect(recommendations).toHaveAttribute('aria-busy', 'false');
		await expect(recommendations.locator('web-fragment')).toHaveCount(1);
	});

	await step('each attempt fired exactly one event', async () => {
		expect(
			await page.evaluate(() => window.fragmentEvents.filter((event) => event.fragmentId === 'test.recommendations')),
		).toEqual([
			{
				fragmentId: 'test.recommendations',
				type: 'error',
				message:
					'Failed to fetch fragment from /fragment-load-events/fragment?widget=recommendations (HTTP Status = 503)',
			},
			{ fragmentId: 'test.recommendations', type: 'load' },
		]);
	});
});

test('error event reports network failures with the original error as the cause', async ({ page }) => {
	// Simulate a network failure (for example the device went offline) for the recommendations fragment.
	await page.route(recommendationsUrl, (route) => {
		if (route.request().resourceType() !== 'fetch') return route.fallback();
		return route.abort('internetdisconnected');
	});

	await page.goto('/fragment-load-events/');

	const recommendations = page.getByRole('region', { name: 'Recommendations' });

	await expect(recommendations.getByRole('alert')).toContainText(
		'Failed to fetch fragment from /fragment-load-events/fragment?widget=recommendations',
	);
	await expect(page.getByRole('region', { name: 'Product' }).getByRole('heading')).toHaveText('Product details');

	// fetch() rejects with a TypeError on network errors
	expect(await page.evaluate(() => window.reportedErrors.map((error) => (error.cause as Error).name))).toEqual([
		'TypeError',
	]);
});

test('error event reports a response that fails midway', async ({ page }) => {
	// The server cuts the response to the recommendations fragment's fetch off after the first chunk,
	// as when the connection is lost. See vite.config.ts.
	await page.route(recommendationsUrl, (route) => {
		if (route.request().resourceType() !== 'fetch') return route.fallback();
		return route.continue({ url: route.request().url().replace('widget=recommendations', 'widget=cut-off') });
	});

	await page.goto('/fragment-load-events/');

	const recommendations = page.getByRole('region', { name: 'Recommendations' });

	await expect(recommendations.getByRole('alert')).toContainText(
		'Failed to stream fragment from /fragment-load-events/fragment?widget=recommendations',
	);
	await expect(recommendations).toHaveAttribute('aria-busy', 'false');
	// what was streamed before the failure stays in the fragment
	await expect(recommendations.getByText('The first of many')).toBeAttached();
	await expect(page.getByRole('region', { name: 'Product' }).getByRole('heading')).toHaveText('Product details');

	// the reason is the error the browser failed the response's stream with, and nothing else reports it:
	// failOnBrowserErrors fails this test if it surfaces as an unhandled rejection
	expect(
		await page.evaluate(() =>
			window.fragmentEvents.filter((event) => event.fragmentId === 'test.recommendations').map((event) => event.type),
		),
	).toEqual(['error']);
	expect(await page.evaluate(() => window.reportedErrors.map((error) => error.cause instanceof Error))).toEqual([true]);
});

test('error event reports code of Web Fragments that fails to load', async ({ page }) => {
	// Fragments that export named iframes need a module that is loaded separately. A deploy of the app shell can replace it.
	await page.route(/nested-iframes[^/]*\.js/, (route) =>
		route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("this module is broken")' }),
	);
	// Let the module fail before the fragment's iframe is ready, which must not cause an unhandled rejection either.
	// (the * matches the marker in the url of the iframe's request)
	await page.route('**/nested-iframes/*', async (route) => {
		if (route.request().resourceType() === 'document') await new Promise((resolve) => setTimeout(resolve, 500));
		await route.continue();
	});
	const iframeLoaded = page.waitForEvent(
		'requestfinished',
		(request) => request.url().endsWith('/nested-iframes/?__wf=reframed') && request.resourceType() === 'document',
	);
	await page.goto('/fragment-load-events/');

	const event = await page.evaluate(
		() =>
			new Promise((resolve) => {
				const fragment = document.createElement('web-fragment');
				fragment.setAttribute('fragment-id', 'test.nested-iframes');
				fragment.setAttribute('src', '/nested-iframes/');
				fragment.addEventListener('load', () => resolve('load'));
				fragment.addEventListener('error', (event) => resolve(`error: ${(event as ErrorEvent).message}`));
				document.body.append(fragment);
			}),
	);
	expect(event).toBe('error: this module is broken');
	await iframeLoaded;
});

/**
 * Test instrumentation, not part of the usage example: records the state of each fragment when its load event fires.
 */
async function recordFragmentStateOnLoad(page: Page) {
	await page.addInitScript(() => {
		window.fragmentStateOnLoad = {};
		// load doesn't bubble, so listen in the capture phase
		document.addEventListener(
			'load',
			(event) => {
				const fragment = event.target as HTMLElement;
				if (fragment.localName !== 'web-fragment') return;

				const fragmentId = fragment.getAttribute('fragment-id')!;
				const fragmentHost = fragment.shadowRoot?.querySelector('web-fragment-host');
				const iframe = document.querySelector<HTMLIFrameElement>(`iframe[name="wf:${fragmentId}"]`);

				window.fragmentStateOnLoad[fragmentId] = {
					readyState: iframe?.contentDocument?.readyState,
					status: fragmentHost?.shadowRoot?.querySelector('#fragment-status')?.textContent,
					displayed: !!fragmentHost,
				};
			},
			{ capture: true },
		);
	});
}

declare global {
	interface Window {
		fragmentEvents: Array<{ fragmentId: string; type: string; message?: string }>;
		reportedErrors: Error[];
		fragmentStateOnLoad: Record<string, { readyState?: string; status?: string | null; displayed: boolean }>;
	}
}
