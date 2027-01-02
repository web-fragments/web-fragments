import { test, expect, Locator, Frame } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
let fragmentContext: Frame;

beforeEach(async ({ page }) => {
	await page.goto('/reframing/');

	fragment = page.locator('web-fragment');
	fragmentContext = await getFragmentContext(fragment);

	await expect(fragment.getByRole('heading')).toHaveText('hello world!');
});

test('window sizing in fragment should delegate to the main context', async ({ page }) => {
	const sizeProperties = ['innerWidth', 'innerHeight', 'outerWidth', 'outerHeight'];
	// the fragment has a visualViewport of its own to patch, see fragment-monkey-patching
	const viewportProperties = ['width', 'height', 'scale', 'pageTop'].map((property) => `visualViewport.${property}`);
	for (const property of [...sizeProperties, ...viewportProperties]) {
		await step(`should delegate ${property} to the main context`, async () => {
			expect(await page.evaluate(`window.${property} === fragmentContext().${property}`)).toBe(true);
		});
	}
});

test('documentElement, head, and body sizing in fragment should delegate to the main context', async ({ page }) => {
	for (const element of ['documentElement', 'head', 'body']) {
		for (const property of ['clientHeight', 'clientWidth']) {
			await step(`should delegate ${element}.${property} to the main context`, async () => {
				expect(
					await page.evaluate(`document.${element}.${property} === fragmentContext().document.${element}.${property}`),
				).toBe(true);
			});
		}
	}
});

test('DOM related observers should be delegate to the main context', async ({ page }) => {
	const observers = ['IntersectionObserver', 'MutationObserver', 'ResizeObserver'];
	for (const property of observers) {
		await step(`should delegate ${property} to the main context`, async () => {
			// the fragment has a constructor of its own to patch, see fragment-monkey-patching
			expect(await page.evaluate(`new (fragmentContext().${property})(() => {}) instanceof window.${property}`)).toBe(
				true,
			);
		});
	}
});

test('Node, Document, Element be from the to the main context', async () => {
	expect(await fragmentContext.evaluate(`document.querySelector('h2') instanceof Node`)).toBe(true);
	expect(await fragmentContext.evaluate(`document.querySelector('h2') instanceof Element`)).toBe(true);
	expect(await fragmentContext.evaluate(`document.querySelector('h2').firstChild instanceof Text`)).toBe(true);
});

test('instanceof should recognize objects of the main context for every constructor', async () => {
	await step('instances of classes that inherit the patch', async () => {
		const results = await fragmentContext.evaluate(() => {
			const main = window.parent as Window & typeof globalThis;
			const styleSheet = new main.CSSStyleSheet();
			styleSheet.insertRule('a { color: red }');

			return {
				div: document.createElement('div') instanceof HTMLDivElement,
				divIsNotASpan: !(document.createElement('div') instanceof HTMLSpanElement),
				circle: document.createElementNS('http://www.w3.org/2000/svg', 'circle') instanceof SVGCircleElement,
				event: new main.MouseEvent('click') instanceof MouseEvent,
				parentEvent: new main.MouseEvent('click') instanceof UIEvent,
				rule: styleSheet.cssRules[0] instanceof CSSStyleRule,
			};
		});
		expect(results).toEqual({
			div: true,
			divIsNotASpan: true,
			circle: true,
			event: true,
			parentEvent: true,
			rule: true,
		});
	});

	await step('no constructor is left without the patch', async () => {
		const unpatched = await fragmentContext.evaluate(() => {
			const nativeHasInstance = Function.prototype[Symbol.hasInstance];

			return Object.getOwnPropertyNames(window).filter((name) => {
				if (!/^[A-Z]/.test(name)) return false;
				const value = Object.getOwnPropertyDescriptor(window, name)!.value;
				return (
					typeof value === 'function' &&
					// constructors shared with the main context don't need the patch
					value !== window.parent[name as keyof Window] &&
					value[Symbol.hasInstance] === nativeHasInstance
				);
			});
		});
		expect(unpatched).toEqual([]);
	});
});

test('matchMedia should delegate to the main context', async () => {
	// the iframe window/document have 0px width so '(max-width: 755px)' returns false unless patched
	expect(await fragmentContext.evaluate(`window.matchMedia('(max-width: 755px)').matches`)).toBe(false);
});

test('navigator API should delegate to the main context', async ({ page }) => {
	// the fragment has a navigator of its own to patch, see fragment-monkey-patching
	const readNavigator = () => [
		navigator instanceof Navigator,
		navigator.userAgent,
		navigator.languages,
		navigator.userActivation.hasBeenActive,
	];
	await page.locator('h2').first().click();
	expect(await fragmentContext.evaluate(readNavigator)).toEqual(await page.evaluate(readNavigator));

	const sharesObjects = await page.evaluate(() => {
		const fragmentNavigator = (window as unknown as { fragmentContext(): Window }).fragmentContext().navigator;
		const objects = ['serviceWorker', 'mediaDevices', 'permissions', 'plugins'] as const;
		return objects.every((name) => fragmentNavigator[name] === navigator[name]);
	});
	expect(sharesObjects).toBe(true);
});

test('navigator.clipboard should delegate to the main context', async ({ page, browserName }) => {
	// The fragment's navigator reads its properties from the main context's
	expect(await page.evaluate(`navigator.clipboard === fragmentContext().navigator.clipboard`)).toBe(true);

	// playwright + webkit doesn't seem to support granting Clipboard API permissions
	// see https://github.com/microsoft/playwright/issues/25666
	// eslint-disable-next-line playwright/no-conditional-in-test
	if (browserName === 'webkit') {
		return;
	}

	await page.evaluate(`navigator.clipboard.writeText('')`);
	expect(await page.evaluate(`navigator.clipboard.readText()`)).toBe('');
	await page.locator('button#clipboardWriteButton').click();
	expect(await page.evaluate(`navigator.clipboard.readText()`)).toMatch(/http:\/\/127\.0\.0\.1:\d+\/reframing\/ @ .+/);
});

test('document.title should read the value from <title> element, and write to it as well', async ({ page }) => {
	expect(await fragmentContext.evaluate(`document.title`)).toBe('hello fragment');
	// TODO: should we update the parent title when a bound fragment is initialized?
	//expect(await page.evaluate(`document.title`)).toBe('hello fragment');
	expect(await fragmentContext.evaluate(`document.title = 'hello fragment 2'`)).toBe('hello fragment 2');
	expect(await fragmentContext.evaluate(`document.title`)).toBe('hello fragment 2');
	// and we should also update the parent title
	expect(await page.evaluate(`document.title`)).toBe('hello fragment 2');
});
