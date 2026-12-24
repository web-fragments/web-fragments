import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('script loading in fragments', async ({ page }) => {
	await page.goto('/web-components/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page).toHaveTitle('WF Playground: web-components');
		await expect(page.locator('h1')).toHaveText('WF Playground: web-components');
	});

	await step('ensure a web component in the main document works', async () => {
		await expect(page.locator('test-component').first()).toHaveText('hello from main');
	});

	const fragment1 = page.locator('web-fragment').nth(0);
	const fragment2 = page.locator('web-fragment').nth(1);

	await step('ensure the first fragment loaded with custom elements', async () => {
		// TODO: this expectation is wrong, but we have it here to document the current behavior
		// The first element is instantiated by the browser because it's found in the DOM.
		// We currently can't override it, so we get it from main.
		await expect(fragment1.locator('test-component').nth(0)).toHaveText('hello from main');
		// the second element is created via document.createElement and we get it correctly from the fragment context
		await expect(fragment1.locator('test-component').nth(1)).toHaveText(/hello from fragment 0\.\d+/);
	});

	await step('ensure the second fragment loaded with custom elements', async () => {
		// TODO: this expectation is wrong, but we have it here to document the current behavior
		// The first element is instantiated by the browser because it's found in the DOM.
		// We currently can't override it, so we get it from main.
		await expect(fragment2.locator('test-component').nth(0)).toHaveText('hello from main');
		// the second element is created via document.createElement and we get it correctly from the fragment context
		await expect(fragment2.locator('test-component').nth(1)).toHaveText(/hello from fragment 0\.\d+/);
		// since the two fragments are isolated from each other, they should have unique instances of the custom element
		await expect(fragment2.locator('test-component').nth(1)).not.toHaveText(
			await fragment1.locator('test-component').nth(1).innerText(),
		);
	});
});

test('customized built-in elements in fragments', async ({ page, browserName }) => {
	test.skip(browserName === 'webkit', "WebKit doesn't support customized built-in elements");

	await page.goto('/web-components/');

	const fragment = page.locator('web-fragment').nth(0);
	await expect(fragment.getByRole('heading')).toHaveText('Fragment with WC');
	const fragmentContext = await getFragmentContext(fragment);

	await step('define the same customized built-in element in the main document and in the fragment', async () => {
		const defineTestButton = (label: string) => {
			window.customElements.define(
				'test-button',
				class extends HTMLButtonElement {
					connectedCallback() {
						this.textContent = 'hello from ' + label;
					}
				},
				{ extends: 'button' },
			);
		};
		await page.evaluate(defineTestButton, 'main');
		await fragmentContext.evaluate(defineTestButton, 'fragment');
	});

	await step('document.createElement() uses the definition of the fragment', async () => {
		await fragmentContext.evaluate(() => {
			document.body.appendChild(document.createElement('button', { is: 'test-button' }));
		});
		await expect(fragment.getByRole('button').nth(0)).toHaveText('hello from fragment');
	});

	await step('document.createElementNS() uses the definition of the fragment', async () => {
		await fragmentContext.evaluate(() => {
			document.body.appendChild(
				document.createElementNS('http://www.w3.org/1999/xhtml', 'button', { is: 'test-button' }),
			);
		});
		await expect(fragment.getByRole('button').nth(1)).toHaveText('hello from fragment');
	});
});
