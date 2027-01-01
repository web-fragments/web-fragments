import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, holdRequests } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('reframed: module and defer scripts run in order before DOMContentLoaded', async ({ page }) => {
	const dynamicModule = await holdRequests(page, '**/reframed-deferred-scripts/dynamic-module.js*');
	await page.goto('/reframed-deferred-scripts/');

	const fragment = page.locator('web-fragment[fragment-id="test.reframed-deferred-scripts"]');
	const executionOrder = fragment.locator('#execution-order');

	await step('fragment renders', async () => {
		await expect(fragment.getByRole('heading')).toHaveText('reframed-deferred-scripts fragment');
	});

	await step(
		'module and defer scripts run in document order after the html is parsed, then DOMContentLoaded fires',
		async () => {
			await expect(executionOrder).toContainText('DOMContentLoaded');
			expect((await executionOrder.textContent())!.split(', ').slice(0, 7)).toEqual([
				'readystatechange: interactive',
				'slow module (last element parsed: true)',
				'imported module',
				'inline module (readyState: interactive)',
				'defer script',
				'fast module',
				'DOMContentLoaded',
			]);
		},
	);

	await step('a module script inserted by the fragment while it loads does not delay DOMContentLoaded', async () => {
		dynamicModule.release();
		await expect(executionOrder).toContainText('dynamic module');
		const order = (await executionOrder.textContent())!.split(', ');
		expect(order.indexOf('dynamic module')).toBeGreaterThan(order.indexOf('DOMContentLoaded'));
	});

	await step('the DOMContentLoaded listener of a slow module script runs', async () => {
		const clickCount = fragment.locator('#click-count');
		await fragment.getByRole('button', { name: 'Party!' }).click();
		await expect(clickCount).toHaveText('1');
		await fragment.getByRole('button', { name: 'Party!' }).click();
		await expect(clickCount).toHaveText('2');
	});
});

test('reframed: module and defer scripts download while the html is parsed', async ({ page }) => {
	const network: string[] = [];
	const scriptName = (url: string) => url.match(/\/reframed-deferred-scripts\/([\w-]+)\.js/)?.[1];
	page.on('request', (request) => network.push(`start ${scriptName(request.url())}`));
	page.on('requestfinished', (request) => network.push(`end ${scriptName(request.url())}`));

	await page.goto('/reframed-deferred-scripts/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-deferred-scripts"]');
	await expect(fragment.locator('#execution-order')).toContainText('DOMContentLoaded');

	for (const script of ['slow-module', 'defer-script', 'fast-module']) {
		await step(`${script} starts to download before the html is parsed, and downloads only once`, async () => {
			const start = network.indexOf(`start ${script}`);
			expect(start).toBeGreaterThan(-1);
			expect(start).toBeLessThan(network.indexOf('end parser-blocking-script'));
			// the import of the inline module that runs before the defer script and the fast module
			expect(start).toBeLessThan(network.indexOf('start imported-module'));
			expect(network.filter((entry) => entry === `start ${script}`)).toHaveLength(1);
		});
	}
});
