import { test, expect, type Frame, type Locator } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

let fragment: Locator;
let fragmentContext: Frame;

beforeEach(failOnBrowserErrors);

beforeEach(async ({ page }) => {
	await page.goto('/element-from-point/');
	fragment = page.locator('web-fragment');
	await expect(fragment.locator('#card p')).toBeVisible();
	fragmentContext = await getFragmentContext(fragment);
});

async function getPosition(locator: Locator) {
	const { x, y, height } = (await locator.boundingBox())!;
	return { x: x + 20, y: y + height / 2 };
}

test('a fragment finds its elements at a position, also below an element of the app shell', async () => {
	const result = await fragmentContext.evaluate(
		({ x, y }) => ({
			element: document.elementFromPoint(x, y) === document.querySelector('#second'),
			elements: document.elementsFromPoint(x, y).map((element) => element.localName),
			isArray: document.elementsFromPoint(x, y) instanceof Array,
		}),
		await getPosition(fragment.locator('#second')),
	);
	expect(result).toEqual({ element: true, elements: ['li', 'ul', 'wf-body', 'wf-html'], isArray: true });
});

test('a fragment does not get the elements of the app shell', async ({ page }) => {
	const result = await fragmentContext.evaluate(
		({ x, y }) => [
			document.elementFromPoint(x, y),
			document.elementsFromPoint(x, y),
			document.caretPositionFromPoint(x, y),
			document.caretRangeFromPoint(x, y),
			document.elementFromPoint(-1, -1),
			document.caretPositionFromPoint(-1, -1),
		],
		await getPosition(page.locator('h1')),
	);
	expect(result).toEqual([null, [], null, null, null, null]);
});

test('a fragment finds nothing next to it', async ({ page }) => {
	await page.locator('#cover').evaluate((cover) => cover.remove());
	const { x, y, width, height } = (await fragment.boundingBox())!;
	const positions = [
		[x + width + 20, y + height / 2],
		[x - 20, y + height / 2],
		[x + 20, y + height + 20],
		[x + 20, y - 20],
	];
	const results = await fragmentContext.evaluate(
		(positions) =>
			positions.map(([x, y]) => [
				document.elementFromPoint(x, y),
				// browsers find the closest text
				document.caretPositionFromPoint(x, y),
				document.caretRangeFromPoint(x, y),
			]),
		positions,
	);
	expect(results).toEqual(positions.map(() => [null, null, null]));
});

test('a fragment finds an element without a box by its text', async ({ page }) => {
	await page.locator('#cover').evaluate((cover) => cover.remove());
	const [found, native] = await fragmentContext.evaluate(() => {
		const element = document.querySelector('#contents')!;
		const range = document.createRange();
		range.selectNodeContents(element);
		const { x, y, height } = range.getBoundingClientRect();
		let root: Node = element;
		while (root.parentNode) root = root.parentNode;
		// WebKit returns the parent
		return [document, root as ShadowRoot].map((node) => node.elementFromPoint(x + 5, y + height / 2)?.localName);
	});
	expect(found).toBe(native);
});

test('a caret in a text field', async ({ page }) => {
	await page.locator('#cover').evaluate((cover) => cover.remove());
	for (const id of ['input', 'textarea']) {
		const field = fragment.locator(`#${id}`);
		const { x, y } = (await field.boundingBox())!;
		const result = await fragmentContext.evaluate(
			({ id, x, y }) => {
				const field = document.getElementById(id)!;
				const position = document.caretPositionFromPoint(x, y)!;
				const range = document.caretRangeFromPoint(x, y)!;
				return {
					isField: position.offsetNode === field,
					isInValue: position.offset > 3,
					elementAfterRange: (range.startContainer.childNodes[range.startOffset] as Element).id,
				};
			},
			{ id, x: x + 60, y: y + 12 },
		);
		expect(result).toEqual({ isField: true, isInValue: true, elementAfterRange: id });
	}
});

test('a fragment finds the text at a position', async ({ page }) => {
	await page.locator('#cover').evaluate((cover) => cover.remove());
	const result = await fragmentContext.evaluate(
		({ x, y }) => {
			const position = document.caretPositionFromPoint(x, y)!;
			const range = document.caretRangeFromPoint(x, y)!;
			return {
				isInText: position.offsetNode === document.querySelector('#second')!.firstChild,
				isInside: position.offset > 0 && position.offset < 'Second item'.length,
				isSameRange: range.startContainer === position.offsetNode && range.startOffset === position.offset,
				isCollapsed: range.collapsed,
			};
		},
		await getPosition(fragment.locator('#second')),
	);
	expect(result).toEqual({ isInText: true, isInside: true, isSameRange: true, isCollapsed: true });
});

test('a fragment finds elements and text in the shadow root of its own element', async ({ page }) => {
	await page.locator('#cover').evaluate((cover) => cover.remove());
	const result = await fragmentContext.evaluate(
		({ x, y }) => {
			const card = document.querySelector('#card')!;
			const shadowRoot = card.shadowRoot!;
			return {
				element: document.elementFromPoint(x, y) === card,
				innerElement: shadowRoot.elementFromPoint(x, y)?.localName,
				text: document.caretPositionFromPoint(x, y, { shadowRoots: [shadowRoot] })?.offsetNode.textContent,
			};
		},
		await getPosition(fragment.locator('#card p')),
	);
	expect(result).toEqual({ element: true, innerElement: 'p', text: 'Text in a card' });
});

test('wrong arguments throw the errors of the native functions', async () => {
	const errors = await fragmentContext.evaluate(() =>
		(['elementFromPoint', 'elementsFromPoint', 'caretPositionFromPoint'] as const).map((name) => {
			try {
				return String((document[name] as (x: unknown) => unknown)('a'));
			} catch (error) {
				return error instanceof TypeError;
			}
		}),
	);
	expect(errors).toEqual([true, true, true]);

	// its arguments are optional
	const range = await fragmentContext.evaluate(() => document.caretRangeFromPoint(NaN));
	expect(range).toBe(null);
});

test('a script replaces one of the functions', async () => {
	const element = await fragmentContext.evaluate(
		({ x, y }) => {
			const elementFromPoint = document.elementFromPoint.bind(document);
			document.elementsFromPoint = (x, y) => [document.elementFromPoint(x, y)!];
			document.elementFromPoint = (x, y) => elementFromPoint(x, y);
			return document.elementsFromPoint(x, y)[0]?.id;
		},
		await getPosition(fragment.locator('#second')),
	);
	expect(element).toBe('second');
});
