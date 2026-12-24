import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('a fragment without <html>, <head> and <body> tags has these elements', async ({ page }) => {
	await page.goto('/omitted-tags/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveCSS('color', 'rgb(0, 128, 0)');

	const fragmentContext = await getFragmentContext(fragment);
	const describeChildren = (selector: string) =>
		fragmentContext.evaluate(
			(selector) => Array.from(document.querySelector(selector)!.children, (child) => child.localName),
			selector,
		);
	expect(await describeChildren('html')).toEqual(['wf-head', 'wf-body']);
	expect(await describeChildren('head')).toEqual(['meta', 'title', 'style', 'script', 'style']);
	expect(await describeChildren('body')).toEqual(['h2', 'script']);
	await expect(fragment.locator('wf-body')).toContainText('added to the body');
});
