import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// writable-dom, which streams in the html of fragments that aren't pierced, preloads modules before the import map that
// precedes them is added, and some browsers ignore an import map that is added after the first module started to load
test.skip(process.env.PIERCING === 'false', 'some browsers ignore the import map of a streamed in fragment');

test('reframed: modules download only once the import map before them is added', async ({ page }) => {
	const requests: string[] = [];
	page.on('request', (request) => requests.push(new URL(request.url()).pathname.split('/').pop()!));

	const { promise: released, resolve: release } = Promise.withResolvers<void>();
	await page.route('**/blocking.js', async (route) => {
		await released;
		await route.continue();
	});

	await page.goto('/reframed-import-map/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-import-map"]');
	const fragmentContext = await getFragmentContext(fragment);

	await step('while a parser-blocking script loads, the modules after the import map wait', async () => {
		// last.js comes after the modules, so they would have been requested by now
		await expect.poll(() => requests).toContain('last.js');
		expect(requests).not.toContain('module.js');
		expect(requests).not.toContain('dependency.js');
	});

	release();

	await step('the module uses the import map', async () => {
		await expect
			.poll(() => fragmentContext.evaluate('executionOrder'))
			.toEqual(['blocking', 'last', 'module (dependency: mapped)', 'DOMContentLoaded']);
	});
});
