import { test, expect, type Frame } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		inScript: [cartType: string, isCart: boolean, laterType: string];
		afterScript: boolean;
		[name: string]: unknown;
	}
}

let fragmentContext: Frame;

beforeEach(async ({ page }) => {
	await page.goto('/named-access/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveText('named-access fragment');
	fragmentContext = await getFragmentContext(fragment);
	await fragmentContext.waitForFunction(() => document.readyState === 'complete');
});

test('elements with an id or name are global variables', async () => {
	const result = await fragmentContext.evaluate(() => ({
		inScript: window.inScript[1],
		afterScript: window.afterScript,
		form: window.checkout === document.querySelector('form'),
		input: window.quantity,
		twice: (window.twice as NodeList).length,
		own: Object.keys(window).includes('checkout'),
	}));
	expect(result).toEqual({
		inScript: true,
		afterScript: true,
		form: true,
		// only a few elements are available by their name
		input: undefined,
		twice: 2,
		own: false,
	});
});

test('variables and built-in functions win over elements', async () => {
	const result = await fragmentContext.evaluate(() => ({
		variable: window.App,
		assigned: window.cart,
		fetch: typeof window.fetch,
		toString: typeof window.toString,
	}));
	expect(result).toEqual({ variable: 'my app', assigned: 'assigned', fetch: 'function', toString: 'function' });
});

test('objects that inherit from window have their own variables', async () => {
	const result = await fragmentContext.evaluate(() => {
		const scope = Object.create(window);
		scope.checkout = 'changed';
		return [scope.checkout, window.checkout === document.querySelector('form')];
	});
	expect(result).toEqual(['changed', true]);
});

test('elements that are added, changed and removed later', async () => {
	const result = await fragmentContext.evaluate(async () => {
		const container = document.createElement('div');
		container.innerHTML = '<p id="nested"></p>';
		document.body.append(container);
		await Promise.resolve();
		const nested = container.firstElementChild!;
		const added = window.nested === nested;
		nested.id = 'renamed';
		await Promise.resolve();
		const renamed = [window.nested, window.renamed === nested];
		container.remove();
		const removed = [window.renamed, 'renamed' in window];
		document.body.append(container);
		await Promise.resolve();
		return { added, renamed, removed, again: window.renamed === nested };
	});
	expect(result).toEqual({
		added: true,
		renamed: [undefined, true],
		removed: [undefined, false],
		again: true,
	});
});

test('a script sees elements that were added right before it', async () => {
	const result = await fragmentContext.evaluate(() => {
		const element = document.createElement('p');
		element.id = 'justAdded';
		const script = document.createElement('script');
		script.textContent = 'window.found = justAdded';
		document.body.append(element, script);
		return window.found === element;
	});
	expect(result).toBe(true);
});

test('names of elements that are gone are forgotten', async () => {
	const count = await fragmentContext.evaluate(async () => {
		// this is slow if every name is looked up in all of these
		for (let i = 0; i < 20_000; i++) document.body.append(document.createElement('i'));
		for (let i = 0; i < 5_000; i++) {
			const element = document.createElement('p');
			element.id = `generated-${i}`;
			document.body.append(element);
			if (i % 100 === 0) await Promise.resolve();
			element.remove();
		}
		await Promise.resolve();
		return Object.getOwnPropertyNames(window.Window.prototype).filter((name) => name.startsWith('generated-')).length;
	});
	expect(count).toBeLessThan(2_000);
});

test('the elements are not global variables of the app shell', async ({ page }) => {
	expect(await page.evaluate(() => [typeof window.checkout, typeof window.later])).toEqual(['undefined', 'undefined']);
});
