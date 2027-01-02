import { test, expect, type Frame } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragmentContext: Frame;

beforeEach(async ({ page }) => {
	await page.goto('/document-style-sheets/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveText('document-style-sheets fragment');
	fragmentContext = await getFragmentContext(fragment);
});

test('document.styleSheets contains only the style sheets of the fragment', async () => {
	const result = await fragmentContext.evaluate(() => {
		const { styleSheets } = document;
		const idOf = (sheet: CSSStyleSheet | null | undefined) => (sheet?.ownerNode as Element | undefined)?.id;
		let itemWithoutIndex;
		try {
			// @ts-expect-error the index is missing
			styleSheets.item();
		} catch (e) {
			itemWithoutIndex = (e as Error).name;
		}
		return {
			length: styleSheets.length,
			indexes: [idOf(styleSheets[0]), idOf(styleSheets[1]), styleSheets[2]],
			itemWithoutIndex,
			items: [idOf(styleSheets.item(0)), idOf(styleSheets.item(1)), styleSheets.item(2)],
			convertedItems: [undefined, 'x', '1', 1.5, -1].map((index) => idOf(styleSheets.item(index as number)) ?? null),
			iterated: [...styleSheets].map(idOf),
			sliced: Array.prototype.slice.call(styleSheets).map(idOf),
			keys: Object.keys(styleSheets),
			has: [0 in styleSheets, 1 in styleSheets, 2 in styleSheets],
			isList: styleSheets instanceof StyleSheetList,
			same: styleSheets === document.styleSheets,
		};
	});
	expect(result).toEqual({
		length: 2,
		indexes: ['first', 'second', undefined],
		itemWithoutIndex: 'TypeError',
		items: ['first', 'second', null],
		convertedItems: ['first', 'first', 'second', 'second', null],
		iterated: ['first', 'second'],
		sliced: ['first', 'second'],
		keys: ['0', '1'],
		has: [true, true, false],
		isList: true,
		same: true,
	});
});

test('document.styleSheets is live, and its rules can be changed', async ({ page }) => {
	const result = await fragmentContext.evaluate(() => {
		const { styleSheets } = document;
		const style = document.createElement('style');
		document.head.prepend(style);
		styleSheets[0]!.insertRule('h2 { text-decoration-line: underline }');
		return [styleSheets.length, styleSheets[0] === style.sheet, style.sheet!.cssRules.length];
	});
	expect(result).toEqual([3, true, 1]);
	await expect(page.locator('web-fragment').locator('h2')).toHaveCSS('text-decoration-line', 'underline');
});
