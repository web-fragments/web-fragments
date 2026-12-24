import { test, expect, type Frame } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragmentContext: Frame;

beforeEach(async ({ page }) => {
	await page.goto('/document-properties/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveText('document-properties fragment');
	fragmentContext = await getFragmentContext(fragment);
});

test('the collections of document contain the elements of the fragment', async () => {
	const result = await fragmentContext.evaluate(() => ({
		forms: [...document.forms].map((form) => form.name),
		namedForm: document.forms.namedItem('checkout') === document.forms[0],
		images: document.images.length,
		links: [...document.links].map((link) => link.textContent),
		anchors: [...document.anchors].map((anchor) => anchor.name),
		scripts: [...document.scripts].some(({ id }) => id === 'first'),
		embeds: document.embeds.length,
	}));
	expect(result).toEqual({
		forms: ['checkout'],
		namedForm: true,
		images: 1,
		links: ['Help'],
		anchors: ['anchor'],
		scripts: true,
		embeds: 0,
	});
});

test('document.forms, images and scripts are live, and always the same object', async () => {
	const result = await fragmentContext.evaluate(() => {
		const { forms, images, scripts } = document;
		const before = [forms.length, images.length, scripts.length];
		document.body.append(...['form', 'img', 'script'].map((name) => document.createElement(name)));
		const added = [forms, images, scripts].map(({ length }, i) => length - before[i]!);
		return { added, same: forms === document.forms && images === document.images && scripts === document.scripts };
	});
	expect(result).toEqual({ added: [1, 1, 1], same: true });
});

test('document.dir is the direction of the fragment', async ({ page }) => {
	const result = await fragmentContext.evaluate(() => {
		const before = document.dir;
		document.dir = 'rtl';
		return [before, document.dir, document.documentElement.dir];
	});
	expect(result).toEqual(['ltr', 'rtl', 'rtl']);
	expect(await page.evaluate(() => document.dir)).toBe('');
});

test('document.title collapses whitespace, and creates the element if there is none', async () => {
	const result = await fragmentContext.evaluate(() => {
		const initial = document.title;
		document.querySelector('title')!.remove();
		const withoutTitle = document.title;
		document.title = ' New \n title ';
		return [initial, withoutTitle, document.title, document.head.querySelectorAll('title').length];
	});
	expect(result).toEqual(['document-properties fragment', '', 'New title', 1]);
});
