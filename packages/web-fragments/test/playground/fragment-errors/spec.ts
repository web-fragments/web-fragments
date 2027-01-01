import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// This test runs with piercing on and off, and expects the same error in both cases.
test('a fragment that fails shows the same error whether it is pierced or fetched', async ({ page, baseURL }) => {
	await page.goto('/fragment-errors/');
	const fragment = page.locator('web-fragment');

	await step('the error of the gateway is shown, with the headers and source of the response collapsed', async () => {
		await expect(fragment.locator('wf-document > p')).toHaveText(
			'Failed to fetch fragment!' +
				'Fragment: test.fragment-errors' +
				`Endpoint: ${new URL(baseURL!).origin}` +
				`Request: GET ${new URL('/fragment-errors/', baseURL).href}` +
				'Response: HTTP 404 Not Found',
		);
		const headers = fragment.locator('details', { hasText: 'Response headers' }).locator('code');
		await expect(headers).toBeHidden();
		await fragment.getByText('Response headers').click();
		await expect(headers).toBeVisible();
		await expect(headers).toContainText('content-type: text/html; charset=utf-8');

		const source = fragment.locator('details', { hasText: 'Response body' }).locator('code');
		await expect(source).toBeHidden();
		await fragment.getByText('Response body').click();
		await expect(source).toBeVisible();
		await expect(source).toHaveText('<!doctype html><html><body><h2>No such cart</h2></body></html>');
		// the error page itself isn't rendered
		await expect(fragment.getByRole('heading')).toHaveCount(0);
		await expect(fragment.getByText('error fetching')).toHaveCount(0);
	});

	await step('a fetched fragment dispatches an error event', async () => {
		const errors = ['Failed to fetch fragment from /fragment-errors/ (HTTP Status = 404)'];
		await expect
			.poll(() => page.evaluate(() => window.fragmentErrors))
			.toEqual(process.env.PIERCING === 'false' ? errors : []);
	});
});

declare global {
	interface Window {
		fragmentErrors: string[];
	}
}
