import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('fragment creation', async ({ page }) => {
	await page.goto('/fragment-creation/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page).toHaveTitle('WF Playground: fragment-creation');
		await expect(page.locator('h1')).toHaveText('WF Playground: fragment-creation');
	});

	await step('fragment embedded in the initial html should init', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation"]');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
	});

	await step('fragment created via document.createElement should init', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation2"]');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
	});

	await step('fragment created via `new FragmentHost()` should init', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation3"]');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
	});

	await step('fragment can be parameterized via query params in fragment[src]', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation4"]');
		await expect(fragment).toHaveAttribute('src', '/fragment-creation/fragment?name=Natalia');
		await expect(fragment.getByRole('heading')).toHaveText('hello Natalia!');
	});

	// https://github.com/web-fragments/web-fragments/issues/395
	await step('fragment-id set after the fragment is inserted should init', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation5"]');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
	});

	await step('fragment-id and src set one after another after the fragment is inserted should init', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation6"]');
		await expect(fragment.getByRole('heading')).toHaveText('hello Igor!');
	});

	await step('changing fragment-id of an initialized fragment should be ignored with a warning', async () => {
		const warning = page.waitForEvent('console', (message) => message.type() === 'warning');
		const fragment = page.locator('#fragment5');
		await fragment.evaluate((fragment) => fragment.setAttribute('fragment-id', 'test.another-fragment'));

		expect((await warning).text()).toContain('ignores the change of its fragment-id');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
		expect(
			await fragment.evaluate((fragment) => fragment.shadowRoot!.querySelectorAll('web-fragment-host').length),
		).toBe(1);
	});
});

// https://github.com/web-fragments/web-fragments/issues/395
test('fragment-id set after the fragment is inserted', async ({ page }) => {
	const warnings: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'warning') warnings.push(message.text());
	});
	await page.goto('/fragment-creation/');
	await expect(page.locator('web-fragment[fragment-id="test.fragment-creation5"]').getByRole('heading')).toHaveText(
		'hello world!',
	);

	await step('a fragment that has its fragment-id when it is inserted should init right away', async () => {
		const initializedOnInsert = await page.evaluate(() => {
			const fragment = document.createElement('web-fragment');
			fragment.setAttribute('fragment-id', 'test.fragment-creation7');
			document.body.appendChild(fragment);
			return fragment.shadowRoot !== null;
		});
		expect(initializedOnInsert).toBe(true);
		await expect(page.locator('web-fragment[fragment-id="test.fragment-creation7"]').getByRole('heading')).toHaveText(
			'hello world!',
		);
	});

	await step('the last fragment-id set before the fragment inits should win, without a warning', async () => {
		await page.evaluate(() => {
			const fragment = document.createElement('web-fragment');
			fragment.id = 'fragment8';
			document.body.appendChild(fragment);
			fragment.setAttribute('fragment-id', 'test.fragment-creation-not-this-one');
			fragment.setAttribute('fragment-id', 'test.fragment-creation8');
		});
		const fragment = page.locator('#fragment8');
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
		expect(
			await fragment.evaluate((fragment) =>
				[...fragment.shadowRoot!.querySelectorAll('web-fragment-host')].map((host) => host.getAttribute('fragment-id')),
			),
		).toEqual(['test.fragment-creation8']);
		await expect(page.locator('iframe[name="wf:test.fragment-creation-not-this-one"]')).toHaveCount(0);
	});

	await step('setting the same fragment-id again should not warn', async () => {
		await page
			.locator('#fragment5')
			.evaluate((fragment) => fragment.setAttribute('fragment-id', 'test.fragment-creation5'));
	});

	await step('a fragment removed before it inits should not load until it is inserted again', async () => {
		const detachedFragment = await page.evaluateHandle(() => {
			const fragment = document.createElement('web-fragment');
			fragment.id = 'fragment9';
			document.body.appendChild(fragment);
			fragment.setAttribute('fragment-id', 'test.fragment-creation9');
			fragment.remove();
			return fragment;
		});
		// give a fragment that wrongly loaded while detached the chance to create its iframe
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
		expect(await detachedFragment.evaluate((fragment) => fragment.shadowRoot)).toBeNull();
		await expect(page.locator('iframe[name="wf:test.fragment-creation9"]')).toHaveCount(0);

		await page.evaluate((fragment) => document.body.appendChild(fragment), detachedFragment);
		await expect(page.locator('#fragment9').getByRole('heading')).toHaveText('hello world!');
	});

	expect(warnings.filter((warning) => warning.includes('fragment-id'))).toEqual([]);
});

test('fragment initialization', async ({ page }) => {
	await page.goto('/fragment-creation/');

	await step('web-fragments should render good css defaults: display:block and position:static', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation"]');
		await expect(fragment).toHaveCSS('display', 'block');
		await expect(fragment).toHaveCSS('position', 'static');

		const wfDocument = page.locator('web-fragment[fragment-id="test.fragment-creation"] wf-document');
		await expect(wfDocument).toHaveCSS('display', 'block');
		await expect(wfDocument).toHaveCSS('position', 'static');

		const wfHtml = page.locator('web-fragment[fragment-id="test.fragment-creation"] wf-html');
		await expect(wfHtml).toHaveCSS('display', 'block');
		await expect(wfHtml).toHaveCSS('position', 'static');

		const wfHead = page.locator('web-fragment[fragment-id="test.fragment-creation"] wf-head');
		await expect(wfHead).toHaveCSS('display', 'none');

		const wfBody = page.locator('web-fragment[fragment-id="test.fragment-creation"] wf-body');
		await expect(wfBody).toHaveCSS('display', 'block');
		await expect(wfBody).toHaveCSS('position', 'static');
	});

	await step('fragment should have a shadow root which contains fragment host', async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation"]');
		expect(await fragment.evaluate((fragment) => fragment.shadowRoot!.firstElementChild!.tagName)).toBe(
			'WEB-FRAGMENT-HOST',
		);
	});

	await step(`fragment's iframe should have it's name set to fragment-id`, async () => {
		const fragment = page.locator('web-fragment[fragment-id="test.fragment-creation"]');
		await expect(fragment.locator('h2')).toBeVisible();
		const fragmentIframe = page.locator('iframe[name="wf:test.fragment-creation"]');
		await expect(fragmentIframe).toBeAttached();

		const fragment4 = page.locator('web-fragment[fragment-id="test.fragment-creation4"]');
		await expect(fragment4.locator('h2')).toBeVisible();
		const fragmentIframe4 = page.locator('iframe[name="wf:test.fragment-creation4"]');
		await expect(fragmentIframe4).toBeAttached();
	});
});
