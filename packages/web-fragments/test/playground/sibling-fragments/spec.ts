import { test, expect, Frame, Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// The host, the products fragment and the footer fragment each have their own answer to this path, see
// configureSiblingFragments() in vite.config.ts. Their answers may be cached for a minute.
const API_PATH = '/sibling-fragments-api/items';

/** Calls the api with fetch() and with XMLHttpRequest, in the page or in a fragment's context. */
function callApi(context: Page | Frame) {
	return context.evaluate(async (path) => {
		const fromFetch = await (await fetch(path)).text();
		const fromXhr = await new Promise<string>((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			xhr.open('GET', path);
			xhr.onload = () => resolve(xhr.responseText);
			xhr.onerror = () => reject(new Error(`XMLHttpRequest for ${path} failed`));
			xhr.send();
		});
		return [fromFetch, fromXhr];
	}, API_PATH);
}

test('sibling fragments and the host each reach their own server for the same path', async ({ page }) => {
	await page.goto('/sibling-fragments/');

	const products = page.locator('web-fragment[fragment-id="test.sibling-fragments"]');
	const footer = page.locator('web-fragment[fragment-id="test.sibling-fragments-footer"]');

	await step('both fragments render', async () => {
		await expect(products.getByRole('heading')).toHaveText('products');
		await expect(footer.getByRole('heading')).toHaveText('footer');
	});

	await step("the footer's script runs from its own directory", async () => {
		await expect(footer.locator('output')).toHaveText('footer script ran');
	});

	const productsContext = await getFragmentContext(products);
	const footerContext = await getFragmentContext(footer);

	// a second round, so that the browser's HTTP cache has an answer to the same url from each of them
	for (const round of [1, 2]) {
		await step(`each party gets its own answer, round ${round}`, async () => {
			expect(await callApi(page)).toEqual(['host', 'host']);
			expect(await callApi(productsContext)).toEqual(['products', 'products']);
			expect(await callApi(footerContext)).toEqual(['footer', 'footer']);
		});
	}
});
