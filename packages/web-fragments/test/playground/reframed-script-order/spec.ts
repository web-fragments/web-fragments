import { test, expect, Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

const PIERCING = process.env.PIERCING !== 'false';

/**
 * Holds back the response for library.js, the first parser-blocking script of the fragment, until release() is called.
 */
async function holdLibrary(page: Page) {
	const { promise: released, resolve: release } = Promise.withResolvers<void>();
	const { promise: requested, resolve: onRequest } = Promise.withResolvers<void>();
	await page.route('**/library.js', async (route) => {
		onRequest();
		await released;
		await route.continue();
	});
	return { release, requested };
}

test('reframed: scripts wait for the parser-blocking external scripts before them', async ({ page }) => {
	const requests: string[] = [];
	page.on('request', (request) => requests.push(new URL(request.url()).pathname.split('/').pop()!));
	const library = await holdLibrary(page);

	await page.goto('/reframed-script-order/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-script-order"]');
	const executionOrder = fragment.locator('#execution-order');

	await step('only the scripts before library.js run while it loads', async () => {
		await library.requested;
		// the fragment is displayed already, and if it was pierced, it's also portaled into <web-fragment>
		await expect(fragment.getByRole('heading')).toHaveText('reframed-script-order fragment');
		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate('executionOrder')).toEqual(['first inline script']);
		expect(await fragmentContext.evaluate('document.readyState')).toBe('loading');
	});

	await step('the scripts after library.js download while it loads', async () => {
		await expect
			.poll(() => requests)
			.toEqual(expect.arrayContaining(['async-script.js', 'plugin.js', 'missing.js', 'module.js']));
	});

	library.release();

	await step('all scripts run in document order', async () => {
		await expect(executionOrder).toContainText('DOMContentLoaded');
		expect((await executionOrder.textContent())!.split(', ')).toEqual([
			'first inline script',
			'library',
			'inline script (library: loaded; readyState: loading)',
			'plugin',
			'movable script',
			'last inline script (plugin: loaded)',
			'module',
			'DOMContentLoaded',
		]);
	});

	await step('an async script runs after the scripts before it', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		await expect.poll(() => fragmentContext.evaluate('window.asyncScriptSawLibrary')).toBe('loaded');
	});

	await step('every script is downloaded once', async () => {
		for (const script of ['library.js', 'async-script.js', 'plugin.js', 'module.js']) {
			expect(requests.filter((request) => request === script)).toEqual([script]);
		}
	});

	await step('the data block keeps its type', async () => {
		await expect(fragment.locator('#data')).toHaveAttribute('type', 'application/json');
	});
});

test('reframed: scripts that the fragment moves while they wait for their turn run once, and data blocks never', async ({
	page,
}) => {
	// the html of a fragment that isn't pierced is streamed in, so the script doesn't exist yet while library.js loads
	test.skip(!PIERCING, 'only the scripts of a pierced fragment exist before they run');

	const library = await holdLibrary(page);
	await page.goto('/reframed-script-order/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-script-order"]');
	const fragmentContext = await getFragmentContext(fragment);
	await library.requested;
	await expect(fragment.getByRole('heading')).toBeVisible();

	await fragmentContext.evaluate(() => {
		document.body.append(document.querySelector('#movable-script')!);
		document.body.append(document.querySelector('#data')!);
	});
	library.release();

	await expect(fragment.locator('#execution-order')).toContainText('DOMContentLoaded');
	const order = (await fragment.locator('#execution-order').textContent())!;
	expect(order.split('movable script')).toHaveLength(2);
	await expect(fragment.locator('#movable-script')).not.toHaveAttribute('type');
	await expect(fragment.locator('#data')).toHaveAttribute('type', 'application/json');
});
