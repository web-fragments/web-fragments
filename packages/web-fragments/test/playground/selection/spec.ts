import { test, expect, type Frame, type Locator, type Page } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
let fragmentContext: Frame;
let otherFragment: Locator;
let otherContext: Frame;

async function openPage(page: Page) {
	await page.goto('/selection/');
	fragment = page.locator('#fragment');
	otherFragment = page.locator('#other-fragment');
	await expect(fragment.locator('h2')).toHaveText('selection fragment');
	await expect(otherFragment.locator('h2')).toHaveText('other fragment');
	fragmentContext = await getFragmentContext(fragment);
	otherContext = await getFragmentContext(otherFragment);
}

beforeEach(({ page }) => openPage(page));

/** The selection as the fragment sees it. */
const getSelected = (context = fragmentContext) =>
	context.evaluate(() => {
		const selection = getSelection()!;
		const label = (node: Node | null) => node && (node instanceof Text ? node.data : (node as Element).id);
		const range = selection.rangeCount ? selection.getRangeAt(0) : null;
		return {
			text: selection.toString(),
			type: selection.type,
			anchor: [label(selection.anchorNode), selection.anchorOffset],
			focus: [label(selection.focusNode), selection.focusOffset],
			range: range && [label(range.startContainer), range.startOffset, label(range.endContainer), range.endOffset],
		};
	});

const nothing = { text: '', type: 'None', anchor: [null, 0], focus: [null, 0], range: null };

test('text that a script selects', async () => {
	expect(await getSelected()).toEqual(nothing);

	await fragmentContext.evaluate(() => {
		const text = document.querySelector('#text')!;
		getSelection()!.setBaseAndExtent(text.firstChild!, 2, text.lastChild!, 3);
	});
	expect(await getSelected()).toEqual({
		text: 'me bold te',
		type: 'Range',
		anchor: ['Some ', 2],
		focus: [' text', 3],
		range: ['Some ', 2, ' text', 3],
	});

	await fragmentContext.evaluate(() => {
		const text = document.querySelector('#text')!;
		getSelection()!.setBaseAndExtent(text.lastChild!, 3, text.firstChild!, 2);
	});
	expect(await getSelected()).toEqual({
		text: 'me bold te',
		type: 'Range',
		anchor: [' text', 3],
		focus: ['Some ', 2],
		range: ['Some ', 2, ' text', 3],
	});

	await fragmentContext.evaluate(() => getSelection()!.removeAllRanges());
	expect(await getSelected()).toEqual(nothing);
});

test('text that the user selects', async ({ page }) => {
	const events = fragmentContext.evaluate(
		() => new Promise((resolve) => document.addEventListener('selectionchange', () => resolve('changed'))),
	);
	await fragment.locator('b').dblclick();
	expect(await getSelected()).toMatchObject({ text: expect.stringMatching(/^bold ?$/), type: 'Range' });
	expect(await events).toBe('changed');

	await fragment.locator('#editor').click();
	await page.keyboard.press('ControlOrMeta+A');
	expect(await getSelected()).toMatchObject({ text: 'Edit me', type: 'Range' });
});

test('ranges', async () => {
	const result = await fragmentContext.evaluate(() => {
		const text = document.querySelector('#text')!;
		const selection = document.getSelection()!;
		const range = document.createRange();
		range.selectNodeContents(text);
		selection.addRange(range);
		const added = [selection.toString(), selection.getRangeAt(0) === range, selection.rangeCount];

		// there can only be one range
		const other = document.createRange();
		other.selectNodeContents(document.querySelector('#editor')!);
		selection.addRange(other);
		const second = [selection.toString(), selection.rangeCount];

		const bold = text.querySelector('b')!;
		const contains = [bold, document.querySelector('#editor')!].map((node) => selection.containsNode(node));

		let error;
		try {
			selection.getRangeAt(1);
		} catch (e) {
			error = [(e as Error).name, e instanceof DOMException];
		}

		selection.collapseToEnd();
		const collapsed = [selection.isCollapsed, selection.type, selection.focusNode === text];
		selection.extend(text, 1);
		const extended = [selection.toString(), selection.direction];
		selection.removeRange(selection.getRangeAt(0));
		const removed = selection.rangeCount;
		const same = [getSelection() === selection, selection instanceof Selection];
		return { added, second, contains, error, collapsed, extended, removed, same };
	});
	expect(result).toEqual({
		added: ['Some bold text', true, 1],
		second: ['Some bold text', 1],
		contains: [true, false],
		error: ['IndexSizeError', true],
		collapsed: [true, 'Caret', true],
		extended: ['bold text', 'backward'],
		removed: 0,
		same: [true, true],
	});
});

test('the app shell and the fragment only see their own selection', async ({ page }) => {
	await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('#outside')!));
	expect(await getSelected()).toEqual(nothing);

	// a fragment can't remove or change what's selected outside of it
	await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		selection.removeAllRanges();
		selection.modify('extend', 'backward', 'word');
		selection.deleteFromDocument();
		selection.collapse(parent.document.querySelector('#outside'));
	});
	expect(await getPageText(page)).toBe('Text of the app shell');

	await fragmentContext.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('#text')!));
	expect(await getSelected()).toMatchObject({ text: 'Some bold text' });
	expect(await getPageText(page)).toBe('Some bold text');
});

test('document.execCommand()', async ({ page, browserName }) => {
	const run = () =>
		fragmentContext.evaluate(() => ({
			supported: document.queryCommandSupported('bold'),
			done: document.execCommand('bold'),
			state: document.queryCommandState('bold'),
			html: document.querySelector('#editor')!.innerHTML,
		}));

	await page.locator('#outside-editor').click();
	await page.keyboard.press('ControlOrMeta+A');
	expect(await run()).toMatchObject({ done: false, html: 'Edit me' });
	expect(await page.locator('#outside-editor').innerHTML()).toBe('Editor of the app shell');

	// also not if it's selected, but nothing is focused
	await page.evaluate(() => {
		(document.activeElement as HTMLElement).blur();
		getSelection()!.selectAllChildren(document.querySelector('#outside')!);
	});
	const canCopy = () => fragmentContext.evaluate(() => document.queryCommandEnabled('copy'));
	expect(await page.evaluate(() => document.queryCommandEnabled('copy'))).toBe(true);
	// in Firefox it's always true, also in a normal iframe
	expect(await canCopy()).toBe(browserName === 'firefox');
	// editors do this when they start, wherever the focus is
	expect(
		await fragmentContext.evaluate(() => {
			document.execCommand('defaultParagraphSeparator', false, 'p');
			return document.queryCommandValue('defaultParagraphSeparator');
		}),
	).toBe('p');

	await fragmentContext.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('#text')!));
	expect(await canCopy()).toBe(true);

	await fragment.locator('#editor').click();
	await page.keyboard.press('ControlOrMeta+A');
	expect(await run()).toEqual({ supported: true, done: true, state: true, html: '<b>Edit me</b>' });
});

test('commands of a fragment only change the fragment', async ({ page }) => {
	for (const editor of [page.locator('#outside-editor'), otherFragment.locator('#editor')]) {
		await editor.click();
		await page.keyboard.press('ControlOrMeta+A');
		const html = await editor.innerHTML();
		const results = await fragmentContext.evaluate(() => {
			document.querySelector<HTMLElement>('#button')!.focus();
			return ['bold', 'copy', 'delete'].map((command) => document.execCommand(command));
		});
		expect(results).toEqual([false, false, false]);
		expect(await editor.innerHTML()).toBe(html);
	}

	// Firefox keeps the selection of the other editor when an input gets the focus
	await fragment.locator('#input').click();
	await fragmentContext.evaluate(() => {
		document.querySelector<HTMLInputElement>('#input')!.select();
		document.execCommand('insertText', false, 'new');
	});
	await expect(fragment.locator('#input')).toHaveValue('new');
	await expect(otherFragment.locator('#editor')).toHaveText('Other editor');
});

test('document.execCommand("selectAll") selects only the fragment', async ({ page }) => {
	expect(await fragmentContext.evaluate(() => document.execCommand('selectAll'))).toBe(true);
	const { text } = await getSelected();
	expect(text).toContain('Some bold text');
	expect(await getPageText(page)).toBe(text);
	expect(text).not.toContain('app shell');

	await fragment.locator('#editor').click();
	await fragmentContext.evaluate(() => document.execCommand('selectAll'));
	expect(await getSelected()).toMatchObject({ text: 'Edit me' });
});

test('a fragment does not see what is selected in another fragment', async () => {
	await otherContext.evaluate(() => {
		// its class is from the realm of the fragment's iframe
		customElements.define('x-other', class extends HTMLElement {});
		const element = document.createElement('x-other');
		element.append(new Text('Text of the other fragment'));
		document.body.append(element);
		getSelection()!.selectAllChildren(element);
	});
	expect(await getSelected()).toEqual(nothing);

	await fragmentContext.evaluate(() => {
		getSelection()!.deleteFromDocument();
		getSelection()!.removeAllRanges();
	});
	expect(await getSelected(otherContext)).toMatchObject({ text: 'Text of the other fragment', type: 'Range' });
});

test('a script deletes what the user selected', async () => {
	await fragment.locator('b').dblclick();
	await fragmentContext.evaluate(() => getSelection()!.deleteFromDocument());
	await expect(fragment.locator('#text')).toHaveText(/^Some +text$/);
	expect(await getSelected()).toMatchObject({ text: '', type: 'Caret' });
});

test('the selection changes together with its range', async ({ page }) => {
	const editor = fragment.locator('#editor');
	const selectWord = async () => {
		await editor.evaluate((editor) => (editor.innerHTML = 'Edit <i>this</i>, please'));
		await editor.locator('i').dblclick();
		expect(await getSelected()).toMatchObject({ text: 'this' });
	};

	// how editors insert something in place of the selection, such as an emoji
	await selectWord();
	await fragmentContext.evaluate(() => {
		const range = getSelection()!.getRangeAt(0);
		range.deleteContents();
		range.insertNode(new Text(':)'));
		range.collapse(false);
	});
	await page.keyboard.type('ab');
	await expect(editor).toHaveText('Edit :)ab, please');

	await selectWord();
	await fragmentContext.evaluate(() => getSelection()!.getRangeAt(0).surroundContents(document.createElement('mark')));
	expect(await getSelected()).toMatchObject({ text: 'this', type: 'Range' });
	await page.keyboard.type('that');
	await expect(editor).toHaveText('Edit that, please');

	const isSame = await fragmentContext.evaluate(() => {
		const range = document.createRange();
		range.selectNodeContents(document.querySelector('#text')!);
		getSelection()!.removeAllRanges();
		getSelection()!.addRange(range);
		range.setStart(document.querySelector('#text b')!, 0);
		return getSelection()!.getRangeAt(0) === range;
	});
	expect(isSame).toBe(true);
	expect(await getSelected()).toMatchObject({ text: 'bold text' });
});

test('the caret in an input is a caret in front of the input', async () => {
	await fragment.locator('#input').click();
	const caret = await fragmentContext.evaluate(() => {
		const { type, isCollapsed, rangeCount, anchorNode, anchorOffset } = getSelection()!;
		if (rangeCount) getSelection()!.getRangeAt(0).deleteContents();
		return { type, isCollapsed, element: anchorNode && (anchorNode.childNodes[anchorOffset] as Element).id };
	});
	// Firefox doesn't change the selection of the document
	expect([
		{ type: 'Caret', isCollapsed: true, element: 'input' },
		{ type: 'None', isCollapsed: true, element: null },
	]).toContainEqual(caret);
	await expect(fragment.locator('#input')).toBeVisible();
});

async function selectWithMouse(page: Page, from: Locator, to: Locator, offsets = [30, 50]) {
	// pressing the mouse on selected text would move the text
	await page.evaluate(() => getSelection()!.removeAllRanges());
	const start = (await from.boundingBox())!;
	const end = (await to.boundingBox())!;
	await page.mouse.move(start.x + offsets[0], start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(end.x + offsets[1], end.y + end.height / 2, { steps: 5 });
	await page.mouse.up();
}

test('a triple click on the last paragraph of a fragment', async () => {
	// Chromium also selects the line break up to the next text, which is in another fragment or in the app shell
	const getSelectedInBody = (context: Frame) =>
		context.evaluate(() => {
			const selection = getSelection()!;
			return [selection.toString().trim(), document.body.contains(selection.focusNode)];
		});
	await fragment.locator('#end').click({ clickCount: 3 });
	expect(await getSelectedInBody(fragmentContext)).toEqual(['End of the fragment', true]);
	expect(await getSelected(otherContext)).toEqual(nothing);

	await otherFragment.locator('#last').click({ clickCount: 3 });
	expect(await getSelectedInBody(otherContext)).toEqual(['Last paragraph', true]);
	expect(await getSelected()).toEqual(nothing);
});

test('a selection that goes on in the app shell or in another fragment', async ({ page }) => {
	const getSelectedOnPage = () => page.evaluate(() => getSelection()!.toString());

	// every fragment gets its own part
	await selectWithMouse(page, fragment.locator('#end'), otherFragment.locator('#last'));
	const start = await getSelected();
	expect(start).toMatchObject({ type: 'Range', anchor: ['End of the fragment', expect.any(Number)] });
	expect(start.text).toMatch(/^[\w ]* fragment$/);
	const end = await getSelected(otherContext);
	expect(end).toMatchObject({ type: 'Range', focus: ['Last paragraph', expect.any(Number)] });
	expect(end.text).toMatch(/^other fragment\nOther editor\nLast/);

	await selectWithMouse(page, otherFragment.locator('#last'), page.locator('#after'));
	expect(await getSelected()).toEqual(nothing);
	const last = await getSelected(otherContext);
	expect(last.text).toMatch(/^[\w ]*paragraph$/);

	// and its commands only change that part
	expect(await getSelected(otherContext)).toEqual(last);
	expect(await otherContext.evaluate(() => document.execCommand('copy'))).toBe(true);
	expect(await getSelected(otherContext)).toMatchObject({ text: expect.stringContaining(last.text) });
	expect(await getSelectedOnPage()).not.toContain('More');
});

test('a selection that the user makes from the app shell back into a fragment', async ({ page }) => {
	await page.locator('#not-selectable').evaluate((element) => (element.style.height = '100px'));
	await selectWithMouse(page, page.locator('#after'), otherFragment.locator('#last'), [40, 30]);
	const selected = await getSelected(otherContext);
	expect(selected).toMatchObject({ type: 'Range', focus: ['Last paragraph', expect.any(Number)] });
	expect(selected.text).toMatch(/^[\w ]*paragraph$/);
	expect(await getSelected()).toEqual(nothing);

	await otherContext.evaluate(() => getSelection()!.deleteFromDocument());
	await expect(otherFragment.locator('#last')).toHaveText(/^L?a?s?t? ?p?$/);
	await expect(page.locator('#after')).toHaveText('More text of the app shell');
});

test('the focus is in an input outside of the fragment', async ({ page }) => {
	const input = page.locator('#outside-input');
	await fragment.locator('#text').click();
	await input.click();
	await page.keyboard.press('ControlOrMeta+A');

	// Firefox keeps the caret in the fragment, but its commands act on the input
	expect((await getSelected()).text).toBe('');
	const results = await fragmentContext.evaluate(() =>
		['copy', 'cut', 'delete'].map((command) => document.execCommand(command)),
	);
	expect(results).toEqual([false, false, false]);
	expect(await fragmentContext.evaluate(() => document.execCommand('insertText', false, 'changed'))).toBe(false);
	await expect(input).toHaveValue('Input of the app shell');
});

test('the user selects everything and a script deletes it', async ({ page }) => {
	await fragment.locator('#text').click();
	await page.keyboard.press('ControlOrMeta+A');

	const result = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		const isInBody = document.body.contains(selection.anchorNode) && document.body.contains(selection.focusNode);
		selection.deleteFromDocument();
		return { isInBody, isConnected: document.body.isConnected };
	});
	expect(result).toEqual({ isInBody: true, isConnected: true });
	await expect(fragment.locator('#editor')).toHaveCount(0);
	await expect(page.locator('#after')).toHaveText('More text of the app shell');
});

test('a fragment without <html>, in a web component of the app shell', async ({ page }) => {
	await page.locator('#after').evaluate((after) => {
		const component = document.createElement('div');
		component.attachShadow({ mode: 'open' }).innerHTML =
			'<web-fragment fragment-id="selection-snippet" src="/selection/snippet"></web-fragment><p id="secret">Secret</p>';
		after.replaceWith(component);
	});
	const snippet = page.locator('web-fragment[fragment-id="selection-snippet"]');
	const last = snippet.locator('#last');
	await expect(last).toBeVisible();
	const snippetContext = await getFragmentContext(snippet);

	await selectWithMouse(page, last, page.locator('#secret'));
	expect((await getSelected(snippetContext)).text).toMatch(/^[\w ]*paragraph$/);

	await last.click({ clickCount: 3 });
	expect((await getSelected(snippetContext)).text.trim()).toBe('Last paragraph');
	await snippetContext.evaluate(() => getSelection()!.deleteFromDocument());
	await expect(snippet).toHaveText(/^\s*snippet\s+Middle\s*$/);
});

test('a backward selection stays backward when a script changes its range', async ({ page }) => {
	const editor = fragment.locator('#editor');
	await editor.evaluate((editor) => (editor.textContent = 'One two three'));
	await fragmentContext.evaluate(() => getSelection()!.collapse(document.querySelector('#editor')!.firstChild, 7));
	for (const text of ['o', 'wo', 'two']) {
		await page.keyboard.press('Shift+ArrowLeft');
		expect(await getSelected()).toMatchObject({ text });
	}
	await fragmentContext.evaluate(() => getSelection()!.getRangeAt(0).surroundContents(document.createElement('b')));
	await page.keyboard.press('Shift+ArrowLeft');
	expect(await getSelected()).toMatchObject({ text: ' two' });
});

test('a script extends the selection backwards', async () => {
	const positions = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		const text = document.querySelector('#text')!.lastChild!;
		selection.collapse(text, 4);
		selection.extend(text, 2);
		selection.extend(text, 1);
		return [selection.anchorOffset, selection.focusOffset, selection.toString()];
	});
	expect(positions).toEqual([4, 1, 'tex']);
});

test('a script selects an input', async () => {
	const result = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		const range = document.createRange();
		range.selectNode(document.querySelector('#input')!);
		selection.addRange(range);
		const { isCollapsed } = selection;
		const isSame = selection.getRangeAt(0) === range;
		selection.deleteFromDocument();
		return { isCollapsed, isSame, input: document.querySelector('#input') };
	});
	expect(result).toEqual({ isCollapsed: false, isSame: true, input: null });
});

test('the range of a selection stays the same object', async () => {
	await fragment.locator('b').dblclick();
	const result = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		const text = document.querySelector('#text')!;
		const range = selection.getRangeAt(0);
		const isSame = () => selection.getRangeAt(0) === range;

		range.setStart(text.firstChild!, 1);
		const afterChange = isSame();
		selection.removeAllRanges();
		selection.addRange(range);
		range.setStart(text.firstChild!, 2);
		const afterAddRange = isSame();

		const otherRange = document.createRange();
		range.selectNodeContents.call(otherRange, document.querySelector('h2')!);
		const other = [otherRange.toString(), selection.toString(), range.selectNodeContents.name];

		selection.removeRange(range);
		const { rangeCount } = selection;
		selection.selectAllChildren(text);
		const [first, second] = [selection.getRangeAt(0), (selection.selectAllChildren(text), selection.getRangeAt(0))];
		return { afterChange, afterAddRange, other, rangeCount, isReplaced: first !== second };
	});
	expect(result).toEqual({
		afterChange: true,
		afterAddRange: true,
		other: ['selection fragment', 'me bold', 'selectNodeContents'],
		rangeCount: 0,
		isReplaced: true,
	});
});

test('scripts that are inserted into the selection run in the fragment', async ({ page }) => {
	const insertScripts = (name: string) =>
		fragmentContext.evaluate((name) => {
			const ran: string[] = ((window as unknown as { ran: string[] }).ran = []);
			const createScript = (text: string) => {
				const script = document.createElement('script');
				script.textContent = text;
				return script;
			};
			const selection = getSelection()!;
			selection.getRangeAt(0).insertNode(createScript(`ran.push('${name}')`));
			selection
				.getRangeAt(0)
				.cloneRange()
				.insertNode(createScript(`ran.push('${name}, clone')`));

			const code = document.createElement('div');
			code.textContent = `ran.push('${name}, surrounded')`;
			document.body.append(code);
			selection.selectAllChildren(code);
			selection.getRangeAt(0).surroundContents(document.createElement('script'));
			return ran;
		}, name);

	await fragment.locator('b').dblclick();
	expect(await insertScripts('user')).toEqual(['user', 'user, clone', 'user, surrounded']);

	await fragmentContext.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('#text')!));
	expect(await insertScripts('script')).toEqual(['script', 'script, clone', 'script, surrounded']);

	await fragmentContext.evaluate(() => {
		const range = document.createRange();
		range.selectNodeContents(document.querySelector('#editor')!);
		getSelection()!.removeAllRanges();
		getSelection()!.addRange(range);
	});
	expect(await insertScripts('added')).toEqual(['added', 'added, clone', 'added, surrounded']);
	expect(await page.evaluate(() => 'ran' in window)).toBe(false);
});

test('scripts that replace the native functions', async () => {
	const result = await fragmentContext.evaluate(() => {
		const text = document.querySelector('#text')!;
		const { prototype } = Selection;
		const { collapse } = prototype;
		const calls: boolean[] = [];
		prototype.collapse = function (...args) {
			calls.push(this === getSelection());
			return collapse.apply(this, args);
		};
		getSelection()!.collapse(text, 1);

		// some editors add this to the shadow root that they are in, because only Chromium has it
		let root: Node = text;
		while (root.parentNode) root = root.parentNode;
		Object.getPrototypeOf(root).getSelection ??= () => document.getSelection();
		return { calls, offset: getSelection()!.anchorOffset };
	});
	expect(result).toEqual({ calls: [true], offset: 1 });
	await fragment.locator('b').dblclick();
	expect(await getSelected()).toMatchObject({ text: 'bold' });
	await otherFragment.locator('#last').dblclick();
	expect(await getSelected()).toEqual(nothing);
});

test('a page that has no selection, like in Firefox while it is hidden', async ({ page }) => {
	await page.evaluate(() => (document.getSelection = () => null));
	const result = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		selection.collapse(document.body, 0);
		selection.selectAllChildren(document.body);
		selection.addRange(document.createRange());
		return [document.execCommand('bold'), document.execCommand('selectAll'), selection.rangeCount];
	});
	expect(result).toEqual([false, true, 0]);
});

test('document.hasFocus()', async ({ page }) => {
	const getFocus = () => Promise.all([fragmentContext, otherContext].map((c) => c.evaluate(() => document.hasFocus())));
	await fragment.locator('#editor').click();
	expect(await getFocus()).toEqual([true, false]);
	await page.locator('#outside-editor').click();
	expect(await getFocus()).toEqual([false, false]);
});

test('nodes that get shorter while they are selected', async () => {
	const range = await fragmentContext.evaluate(() => {
		const text = document.querySelector('#text')!.lastChild as Text;
		getSelection()!.setBaseAndExtent(text, 1, text, 5);
		text.data = ' te';
		return getSelection()!.getRangeAt(0).endOffset;
	});
	expect(range).toBeLessThanOrEqual(3);
});

test('arguments are handled like in the native methods', async () => {
	const result = await fragmentContext.evaluate(() => {
		const selection = getSelection()!;
		const missing = null as unknown;
		const getError = (run: () => void) => {
			try {
				run();
				return 'none';
			} catch (error) {
				return error instanceof TypeError ? 'TypeError' : (error as Error).name;
			}
		};
		selection.selectAllChildren(document.querySelector('#text'));
		const isSameRange = [null, undefined, '0'].map(
			(index) => selection.getRangeAt(index as number) === selection.getRangeAt(0),
		);
		const errors = {
			getRangeAt: getError(() => (selection.getRangeAt as () => void)()),
			addRange: getError(() => selection.addRange(missing as Range)),
			wrongRange: getError(() => selection.addRange({} as Range)),
			extend: getError(() => selection.extend(missing as Node)),
			selectAllChildren: getError(() => selection.selectAllChildren(missing as Node)),
			doctype: getError(() => selection.selectAllChildren(document.doctype!)),
			contains: getError(() => (document.contains as () => void)()),
		};
		selection.collapse(undefined as unknown as Node);
		return { isSameRange, errors, rangeCount: selection.rangeCount };
	});
	expect(result).toEqual({
		isSameRange: [true, true, true],
		errors: {
			getRangeAt: 'TypeError',
			addRange: 'TypeError',
			wrongRange: 'TypeError',
			extend: 'TypeError',
			selectAllChildren: 'TypeError',
			doctype: 'InvalidNodeTypeError',
			contains: 'TypeError',
		},
		rangeCount: 0,
	});
});

const olderBrowsers = {
	'without getComposedRanges()': () => {
		delete (Selection.prototype as Partial<Selection>).getComposedRanges;
	},
	'where getComposedRanges() gets the shadow roots as separate arguments': () => {
		const { getComposedRanges } = Selection.prototype;
		Object.assign(Selection.prototype, {
			getComposedRanges(this: Selection, ...shadowRoots: ShadowRoot[]) {
				if (!shadowRoots.every((root) => root instanceof ShadowRoot)) throw new TypeError('This is not a shadow root.');
				return getComposedRanges.call(this, { shadowRoots });
			},
		});
	},
};
for (const [name, change] of Object.entries(olderBrowsers)) {
	test(`older browsers ${name}`, async ({ page, browserName }) => {
		await page.addInitScript(change);
		await openPage(page);

		await page.locator('#outside').dblclick();
		expect(await getSelected()).toEqual(nothing);
		expect(await fragmentContext.evaluate(() => document.execCommand('bold'))).toBe(false);

		await fragment.locator('b').dblclick();
		// without getComposedRanges(), only WebKit has no way to tell what's selected in a shadow root
		const isSupported = browserName !== 'webkit' || !name.startsWith('without');
		expect((await getSelected()).text.trim()).toBe(isSupported ? 'bold' : '');
	});
}

test('document.contains()', async () => {
	const result = await fragmentContext.evaluate(() => {
		const added = document.createElement('p');
		const isAdded = () => document.contains(added);
		return {
			element: document.contains(document.querySelector('#text')),
			document: document.contains(document),
			doctype: document.contains(document.doctype),
			nothing: document.contains(null),
			added: [isAdded(), document.body.appendChild(added) && isAdded(), added.remove(), isAdded()],
			outside: document.contains(parent.document.querySelector('#outside')),
		};
	});
	expect(result).toEqual({
		element: true,
		document: true,
		doctype: true,
		nothing: false,
		added: [false, true, undefined, false],
		outside: false,
	});
});

const getPageText = (page: Page) => page.evaluate(() => getSelection()!.toString());
