import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('fragment iframes', async ({ page }) => {
	const iframeRequests: string[] = [];
	page.on('request', (request) => {
		if (request.resourceType() === 'document' && request.frame() !== page.mainFrame()) {
			iframeRequests.push(new URL(request.url()).pathname + new URL(request.url()).search);
		}
	});

	await page.goto('/fragment-iframes/');
	await expect(page).toHaveTitle('WF Playground: fragment-iframes');

	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');

	await step('fragment renders', async () => {
		await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	});

	await step("reframed's own iframe gets the stub, and the fragment doesn't see the marker in its url", async () => {
		expect(iframeRequests).toContain('/fragment-iframes/?__wf=reframed');
		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate(() => location.href)).toBe(page.url());
		await expect(fragment.locator('#fragmentSearch')).toHaveText('');
		expect(page.url()).not.toContain('__wf');
	});

	await step("an iframe in the fragment's html loads the page from the fragment's route", async () => {
		const staticIframe = fragment.locator('iframe#staticIframe').contentFrame();
		await expect(staticIframe.getByRole('heading')).toHaveText('embedded page');
		await expect(staticIframe.locator('#embeddedSearch')).toHaveText('?from=static');
	});

	await step('an iframe that the fragment inserts loads the page from the fragment route', async () => {
		await fragment.locator('button#addIframe').click();
		const dynamicIframe = fragment.locator('iframe#dynamicIframe').contentFrame();
		await expect(dynamicIframe.getByRole('heading')).toHaveText('embedded page');
		await expect(dynamicIframe.locator('#embeddedSearch')).toHaveText('?from=dynamic');
	});

	await step("the fragment's scripts ran once", async () => {
		expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');
	});
});

test("a reload of the fragment doesn't run the fragment's scripts in reframed's iframe", async ({ page }) => {
	await page.goto('/fragment-iframes/');
	const fragment = page.locator('web-fragment[fragment-id="fragment-iframes"]');
	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	expect(await page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('1');

	// a bound fragment reloads the whole page
	const reloaded = page.waitForEvent('load');
	await fragment.locator('button#reload').click();
	await reloaded;

	await expect(fragment.getByRole('heading', { level: 2 })).toHaveText('fragment with iframes');
	expect(page.url()).not.toContain('__wf');
	// once before the reload and once after it, but never in reframed's hidden iframe, which only gets the stub
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fragmentScriptRuns'))).toBe('2');
});
