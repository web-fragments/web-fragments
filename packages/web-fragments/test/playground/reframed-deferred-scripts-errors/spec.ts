import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('reframed: errors in scripts neither hang DOMContentLoaded nor make it fire early', async ({ page }) => {
	await page.goto('/reframed-deferred-scripts-errors/');

	const fragment = page.locator('web-fragment[fragment-id="test.reframed-deferred-scripts-errors"]');
	const executionOrder = fragment.locator('#execution-order');

	await step('DOMContentLoaded fires', async () => {
		await expect(executionOrder).toContainText('DOMContentLoaded', { timeout: 15_000 });
	});

	const order = (await executionOrder.textContent())!.split(', ');

	await step('an unrelated error does not end the wait for an inline module', async () => {
		expect(order.slice(0, 3)).toEqual(['uncaught Error', 'slow import', 'module with slow import']);
	});

	await step(
		'a module that starts after we stopped waiting for it does not end the wait for the next one',
		async () => {
			expect(order.slice(3, 8)).toEqual([
				'uncaught Error',
				'late import',
				'late module',
				'late import',
				'module after the late module',
			]);
		},
	);

	await step('scripts after a module that fails still run in order, then DOMContentLoaded fires', async () => {
		expect(order.slice(8)).toEqual([
			'uncaught SyntaxError', // syntax error
			'uncaught SyntaxError', // missing export
			'uncaught RangeError', // import that throws
			'uncaught TypeError', // unresolvable import
			'module that throws',
			'uncaught TypeError',
			'module with pending top-level await',
			'last module',
			'DOMContentLoaded',
		]);
	});
});
