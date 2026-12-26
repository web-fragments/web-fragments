import { test, expect, Page, Request } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

beforeEach(async ({ page }) => {
	await page.goto('/fragment-redirects/');
});

/**
 * Soft navigates the host to `path` (like a client-side router would) and inserts a bound fragment for it.
 */
async function insertBoundFragment(page: Page, path: string) {
	await page.evaluate((path) => {
		history.pushState({}, '', path);
		const fragment = document.createElement('web-fragment');
		fragment.setAttribute('fragment-id', 'fragment-redirects');
		document.body.appendChild(fragment);
	}, path);
	return page.locator('web-fragment[fragment-id="fragment-redirects"]');
}

/**
 * Inserts an unbound fragment with the given src.
 */
async function insertUnboundFragment(page: Page, src: string) {
	await page.evaluate((src) => {
		const fragment = document.createElement('web-fragment');
		fragment.setAttribute('fragment-id', 'fragment-redirects');
		fragment.setAttribute('src', src);
		document.body.appendChild(fragment);
	}, src);
	return page.locator('web-fragment[fragment-id="fragment-redirects"]');
}

const historyLength = (page: Page) => page.evaluate(() => history.length);

const isIframeRequest = (request: Request) => request.isNavigationRequest() && request.frame().parentFrame() !== null;

test('a bound fragment follows a redirect by replacing the location of the host and the fragment', async ({ page }) => {
	const historyLengthBefore = await historyLength(page);
	const fragment = await insertBoundFragment(page, '/fragment-redirects/app/redirect-in');

	await expect(fragment.locator('h2')).toHaveText('redirect target');
	await expect(page).toHaveURL(/\/fragment-redirects\/app\/redirected$/);
	// the fragment saw the redirected location as soon as its scripts ran
	await expect(fragment.locator('#initialHref')).toHaveText(/\/fragment-redirects\/app\/redirected$/);

	const fragmentContext = await getFragmentContext(fragment);
	expect(await fragmentContext.evaluate(() => location.href)).toMatch(/\/fragment-redirects\/app\/redirected$/);

	// the redirect replaced the pushed history entry instead of adding a new one
	expect(await historyLength(page)).toBe(historyLengthBefore + 1);
});

test('a bound fragment that is redirected outside of the fragment navigates the host to the redirect target', async ({
	page,
}) => {
	const historyLengthBefore = await historyLength(page);
	await insertBoundFragment(page, '/fragment-redirects/app/redirect-out');

	await page.waitForURL(/\/fragment-redirects\/\?out$/);
	await expect(page.locator('h1')).toHaveText('WF Playground: fragment-redirects');
	// location.replace() replaced the pushed history entry instead of adding a new one
	expect(await historyLength(page)).toBe(historyLengthBefore + 1);
});

test('a redirect outside of a bound fragment navigates the host only after the iframe of the fragment has loaded', async ({
	page,
}) => {
	// Make the iframe load much slower than the fetch of the fragment. If the host navigated away in the meantime, the
	// browser would cancel the iframe's request.
	await page.route('**/fragment-redirects/app/redirect-out', async (route) => {
		if (isIframeRequest(route.request())) {
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		await route.continue();
	});

	const events: string[] = [];
	page.on('requestfinished', (request) => {
		if (isIframeRequest(request)) events.push('iframe request finished');
	});
	page.on('requestfailed', (request) => {
		events.push(`request failed: ${request.url()}`);
	});
	page.on('request', (request) => {
		if (request.isNavigationRequest() && !isIframeRequest(request)) events.push('host navigation started');
	});

	await insertBoundFragment(page, '/fragment-redirects/app/redirect-out');
	await page.waitForURL(/\/fragment-redirects\/\?out$/);

	expect(events).toEqual(['iframe request finished', 'host navigation started']);
});

test('an unbound fragment follows a redirect by replacing only its own location', async ({ page }) => {
	const historyLengthBefore = await historyLength(page);
	const fragment = await insertUnboundFragment(page, '/fragment-redirects/app/redirect-in');

	await expect(fragment.locator('h2')).toHaveText('redirect target');
	await expect(fragment.locator('#initialHref')).toHaveText(/\/fragment-redirects\/app\/redirected$/);

	const fragmentContext = await getFragmentContext(fragment);
	expect(await fragmentContext.evaluate(() => location.href)).toMatch(/\/fragment-redirects\/app\/redirected$/);

	// like the src attribute of an iframe, the src attribute keeps the original url
	await expect(fragment).toHaveAttribute('src', '/fragment-redirects/app/redirect-in');

	// the host's location and history are untouched
	await expect(page).toHaveURL(/\/fragment-redirects\/$/);
	expect(await historyLength(page)).toBe(historyLengthBefore);

	// navigating back within the fragment returns to the redirect target, not to the original url
	await fragmentContext.evaluate(() => history.pushState({}, '', '/fragment-redirects/app/elsewhere'));
	expect(await fragmentContext.evaluate(() => location.href)).toMatch(/\/fragment-redirects\/app\/elsewhere$/);
	await fragmentContext.evaluate(() => history.back());
	expect(await fragmentContext.evaluate(() => location.href)).toMatch(/\/fragment-redirects\/app\/redirected$/);
});

test('an unbound fragment that is redirected outside of the fragment shows an error', async ({ page }) => {
	const historyLengthBefore = await historyLength(page);
	const fragment = await insertUnboundFragment(page, '/fragment-redirects/app/redirect-out');

	await expect(fragment.locator('wf-document')).toContainText(
		/the fragment endpoint redirected to http:\/\/[^/]+\/fragment-redirects\/\?out, which is not served by fragment "fragment-redirects"/,
	);

	// the host's location and history are untouched
	await expect(page).toHaveURL(/\/fragment-redirects\/$/);
	expect(await historyLength(page)).toBe(historyLengthBefore);
});
