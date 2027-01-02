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

test('document.getElementsByTagName(), getElementsByName() and getElementById() behave like the native functions', async ({
	page,
}) => {
	await page.goto('/dom-querying/');
	const fragmentContext = await getFragmentContext(page.locator('web-fragment'));
	// the reframed iframe is there before the fragment's html
	await fragmentContext.waitForFunction(() => document.readyState === 'complete');

	await step('getElementsByTagName() returns a live collection', async () => {
		const result = await fragmentContext.evaluate(() => {
			const dialogs = document.getElementsByTagName('dialog');
			const before = dialogs.length;
			const dialog = document.createElement('dialog');
			document.body.append(dialog);
			const after = [dialogs.length, dialogs[0] === dialog];
			dialog.remove();
			return { type: Object.prototype.toString.call(dialogs), before, after, removed: dialogs.length };
		});
		expect(result).toEqual({ type: '[object HTMLCollection]', before: 0, after: [1, true], removed: 0 });
	});

	await step('getElementsByTagName() finds html, head and body', async () => {
		const result = await fragmentContext.evaluate(() => [
			document.getElementsByTagName('html')[0] === document.documentElement,
			document.getElementsByTagName('HEAD')[0] === document.head,
			document.getElementsByTagName('Body')[0] === document.body,
			document.getElementsByTagName('*')[0] === document.documentElement,
		]);
		expect(result).toEqual([true, true, true, true]);
	});

	await step('getElementsByName() returns a list', async () => {
		const result = await fragmentContext.evaluate(() => {
			const inputs = ['card', 'card', '"quoted"'].map((name) => {
				const input = document.createElement('input');
				input.name = name;
				return input;
			});
			document.body.append(...inputs);
			const found = ['card', '"quoted"', 'missing'].map((name) =>
				[...document.getElementsByName(name)].map((input) => inputs.indexOf(input as HTMLInputElement)),
			);
			inputs.forEach((input) => input.remove());
			return found;
		});
		expect(result).toEqual([[0, 1], [2], []]);
	});

	await step('getElementById() accepts any id', async () => {
		const result = await fragmentContext.evaluate(() => {
			const element = document.createElement('p');
			element.id = 'a"b]';
			document.body.append(element);
			const found = document.getElementById('a"b]') === element;
			element.remove();
			return [found, document.getElementById('a"b]'), document.getElementById('')];
		});
		expect(result).toEqual([true, null, null]);
	});
});
