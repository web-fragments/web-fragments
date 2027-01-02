import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('fragment with iframe delivered with the x-frame-options=deny response header should fail gracefully', async ({
	page,
}) => {
	let lastError: Error;
	page.on('pageerror', async (error) => {
		lastError = error;
	});

	// record the error events dispatched by <web-fragment>; they don't bubble, so listen in the capture phase
	await page.addInitScript(() => {
		window.fragmentErrors = [];
		document.addEventListener(
			'error',
			(event) => {
				if ((event.target as Element).localName === 'web-fragment') {
					window.fragmentErrors.push((event as ErrorEvent).error.message);
				}
			},
			{ capture: true },
		);
	});

	await page.goto('/fragment-x-frame-options-deny/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page).toHaveTitle('WF Playground: fragment-x-frame-options-deny');
		await expect(page.locator('h1')).toHaveText('WF Playground: fragment-x-frame-options-deny');
	});

	await step('fragment should forcefully fail when x-frame-options=deny is set', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-x-frame-options-deny"]');
		await expect(fragment).toBeAttached();
		expect(await fragment.innerHTML()).toBe('');
		expect(lastError?.message).toBe(
			'Fragment realm init error!\n' +
				`Loading fragment "test.fragment-x-frame-options-deny" failed. The reframed iframe loaded unexpected content for http://127.0.0.1:${new URL(page.url()).port}/fragment-x-frame-options-deny/!\n` +
				'Expected document title to be "Web Fragments: reframed" but was "undefined"\n' +
				'Ensure that the Web Fragment gateway contains a fragment registration with "routes.navigations" matching path: /fragment-x-frame-options-deny/\n' +
				'Additionally, ensure that the response for the reframed iframe is not delivered with the "X-Frame-Options" response header set to "deny".',
		);
	});

	await step('<web-fragment> should dispatch an error event with the same error', async () => {
		await expect.poll(() => page.evaluate(() => window.fragmentErrors)).toEqual([lastError.message]);
	});
});

declare global {
	interface Window {
		fragmentErrors: string[];
	}
}
