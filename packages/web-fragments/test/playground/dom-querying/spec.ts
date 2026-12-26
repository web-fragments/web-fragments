// cspell:ignore nodename wfhtml wfhead wfbody
import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('DOM querying in fragments', async ({ page }) => {
	await page.goto('/dom-querying/');

	await step('ensure the test harness app loaded', async () => {
		await expect(page.locator('h1')).toHaveText('WF Playground: DOM-querying');
	});

	const fragment = page.locator('web-fragment');

	await step('ensure the dom-querying fragment renders', async () => {
		await expect(fragment.locator('h2')).toHaveText('DOM-querying fragment');
	});

	await step('ensure document.documentElement is patched to return wf-html', async () => {
		await expect(fragment.locator('#document-element-nodename-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-element-tagname-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-element-query-html-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-element-query-wfhtml-checkbox')).toBeChecked();
	});

	await step('ensure document.body is patched to return wf-body', async () => {
		await expect(fragment.locator('#document-body-nodename-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-body-tagname-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-body-query-body-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-body-query-wfbody-checkbox')).toBeChecked();
	});

	await step('ensure document.head is patched to return wf-head', async () => {
		await expect(fragment.locator('#document-head-nodename-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-head-tagname-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-head-query-head-checkbox')).toBeChecked();
		await expect(fragment.locator('#document-head-query-wfhead-checkbox')).toBeChecked();
	});

	await step('ensure document.querySelector() is patched to replace html,body,head elements', async () => {
		await expect(fragment.locator('#child-selector-checkbox')).toBeChecked();
		await expect(fragment.locator('#descendant-selector-checkbox')).toBeChecked();
		await expect(fragment.locator('#next-sibling-selector-checkbox')).toBeChecked();
		await expect(fragment.locator('#class-selector-checkbox')).toBeChecked();
		await expect(fragment.locator('#id-selector-checkbox')).toBeChecked();
	});

	await step('ensure TreeWalkers and NodeIterators rooted at document traverse the fragment DOM', async () => {
		await expect(fragment.locator('#tree-walker-first-child-checkbox')).toBeChecked();
		await expect(fragment.locator('#tree-walker-elements-checkbox')).toBeChecked();
		await expect(fragment.locator('#node-iterator-first-node-checkbox')).toBeChecked();
		await expect(fragment.locator('#node-iterator-elements-checkbox')).toBeChecked();
		await expect(fragment.locator('#node-iterator-filter-checkbox')).toBeChecked();
	});
});

test('an inserted body element acts like a body, whatever its prototype is', async ({ page }) => {
	await page.goto('/dom-querying/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveText('DOM-querying fragment');
	const fragmentContext = await getFragmentContext(fragment);

	const tagNames = await fragmentContext.evaluate(() => {
		const insertNewBody = (method: 'appendChild' | 'append', changePrototype: boolean) => {
			const body = document.body.cloneNode() as HTMLElement;
			if (changePrototype) Object.setPrototypeOf(body, Object.create(Object.getPrototypeOf(body)));
			document.documentElement[method](body);
			const { tagName, nodeName } = body;
			body.remove();
			return `${tagName} ${nodeName}`;
		};
		return {
			appendChild: insertNewBody('appendChild', false),
			append: insertNewBody('append', false),
			appendChildWithChangedPrototype: insertNewBody('appendChild', true),
			appendWithChangedPrototype: insertNewBody('append', true),
		};
	});

	expect(tagNames).toEqual({
		appendChild: 'BODY BODY',
		append: 'BODY BODY',
		appendChildWithChangedPrototype: 'BODY BODY',
		appendWithChangedPrototype: 'BODY BODY',
	});
});
