import { test, expect, Locator, Frame } from '@playwright/test';
const { beforeEach, describe } = test;
import { addStreamedFragment, failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
let fragmentContext: Frame;

declare global {
	interface Window {
		log: string[];
	}
}

const readLog = () => fragmentContext.evaluate(() => window.log);

beforeEach(async ({ page }) => {
	await page.goto('/reframed-event-handler-properties/');

	fragment = page.locator('web-fragment');
	fragmentContext = await getFragmentContext(fragment);

	await expect(fragment.getByRole('heading')).toHaveText('reframed-event-handler-properties fragment');
	await expect.poll(() => fragmentContext.evaluate(() => document.readyState)).toBe('complete');
});

describe('reframed: event handler properties of window and document', () => {
	test('are called for events of the page and of the fragment', async ({ page }) => {
		await fragmentContext.evaluate(() => {
			window.log = [];
			window.onresize = function (event) {
				window.log.push(`window.onresize: ${[this, event.target, event.currentTarget].every((it) => it === window)}`);
			};
			window.onclick = function (event) {
				window.log.push(`window.onclick: ${(event.target as Element).tagName}, ${this === window}`);
			};
			document.onclick = function (event) {
				window.log.push(`document.onclick: ${(event.target as Element).tagName}, ${this === document}`);
			};
		});

		await fragment.getByRole('button').click();
		// a click outside of the fragment isn't an event of the fragment
		await page.locator('h1').click();
		await page.evaluate(() => window.dispatchEvent(new Event('resize')));

		expect(await readLog()).toEqual([
			'document.onclick: BUTTON, true',
			'window.onclick: BUTTON, true',
			'window.onresize: true',
		]);
	});

	test('window.onresize is called when the browser window is resized', async ({ page }) => {
		await fragmentContext.evaluate(() => {
			window.log = [];
			window.onresize = () => window.log.push(`window.onresize: ${window.innerWidth}`);
		});
		await page.setViewportSize({ width: 777, height: 555 });
		await expect.poll(readLog).toContain('window.onresize: 777');
	});

	test('document.onreadystatechange is called while the fragment loads', async () => {
		expect((await readLog()).filter((entry) => entry.startsWith('document.'))).toEqual([
			'document.onreadystatechange: interactive',
			'document.onreadystatechange: complete',
		]);
	});

	test('can be replaced and removed, in the same order as in a page', async () => {
		const log = await fragmentContext.evaluate(() => {
			const log: string[] = [];
			const click = () => {
				document.querySelector('button')!.click();
				log.push('-');
			};
			const unexpected = () => log.push('unexpected');

			window.addEventListener('click', () => log.push('listener 1'));
			window.onclick = unexpected;
			window.addEventListener('click', () => log.push('listener 2'));
			// a handler that replaces another one keeps its position
			window.onclick = () => log.push('handler');
			click();

			window.onclick = null;
			click();

			// a handler that is set again after it was removed comes last
			window.onclick = () => log.push('handler');
			click();

			// like in the browser, anything but a function or an object removes the handler
			window.onclick = 'log.push("unexpected")' as unknown as null;
			log.push(String(window.onclick));
			click();

			const notCallable = { handleEvent: unexpected };
			window.onclick = notCallable as unknown as () => void;
			log.push(String((window.onclick as unknown) === notCallable));
			click();
			return log;
		});

		// prettier-ignore
		expect(log).toEqual([
			'listener 1', 'handler', 'listener 2', '-',
			'listener 1', 'listener 2', '-',
			'listener 1', 'listener 2', 'handler', '-',
			'null', 'listener 1', 'listener 2', '-',
			'true', 'listener 1', 'listener 2', '-',
		]);
	});

	test('can cancel events with their return value', async () => {
		const results = await fragmentContext.evaluate(() => {
			const isCanceled = (target: EventTarget, type: string, returnValue: unknown) => {
				const property = `on${type}` as 'onclick';
				(target as Document)[property] = () => returnValue;
				const canceled = !target.dispatchEvent(
					type === 'error' ? new ErrorEvent(type, { cancelable: true }) : new Event(type, { cancelable: true }),
				);
				(target as Document)[property] = null;
				return canceled;
			};
			return {
				'window.onclick returns false': isCanceled(window, 'click', false),
				'window.onclick returns true': isCanceled(window, 'click', true),
				'window.onclick returns nothing': isCanceled(window, 'click', undefined),
				'document.onclick returns false': isCanceled(document, 'click', false),
				// the other way around for window.onerror: https://html.spec.whatwg.org/#the-event-handler-processing-algorithm
				'window.onerror returns true': isCanceled(window, 'error', true),
				'window.onerror returns false': isCanceled(window, 'error', false),
				'document.onerror returns true': isCanceled(document, 'error', true),
				'document.onerror returns false': isCanceled(document, 'error', false),
			};
		});

		expect(results).toEqual({
			'window.onclick returns false': true,
			'window.onclick returns true': false,
			'window.onclick returns nothing': false,
			'document.onclick returns false': true,
			'window.onerror returns true': true,
			'window.onerror returns false': false,
			'document.onerror returns true': false,
			'document.onerror returns false': true,
		});
	});

	test('are accessors of the same objects as in a page', async () => {
		const results = await fragmentContext.evaluate(() => {
			const ofWindow = Object.getOwnPropertyDescriptor(window, 'onresize')!;
			const ofDocument = Object.getOwnPropertyDescriptor(Document.prototype, 'onclick')!;
			const throwsTypeError = (callback: () => void) => {
				try {
					callback();
					return false;
				} catch (error) {
					return error instanceof TypeError;
				}
			};

			const handler = () => {};
			ofWindow.set!.call(undefined, handler);
			const otherDocument = new DOMParser().parseFromString('', 'text/html');
			otherDocument.onclick = handler;

			return {
				'no this is the window': window.onresize === handler && ofWindow.get!.call(undefined) === handler,
				'the window getter needs a window': throwsTypeError(() => ofWindow.get!.call({})),
				'the window setter needs a window': throwsTypeError(() => ofWindow.set!.call({}, handler)),
				'the document getter needs a document': throwsTypeError(() => ofDocument.get!.call(undefined)),
				'they are functions of the fragment': ofWindow.get instanceof Function && ofDocument.set instanceof Function,
				'the document inherits them': !Object.hasOwn(document, 'onclick'),
				'another document has its own handlers': otherDocument.onclick === handler && document.onclick === null,
			};
		});
		expect(Object.entries(results).filter(([, isLikeInPage]) => !isLikeInPage)).toEqual([]);
	});

	test('the prefixed animation handlers are called', async () => {
		const log = await fragmentContext.evaluate(() => {
			const log: string[] = [];
			const handlers = window as unknown as Record<string, (event: Event) => void>;
			handlers.onwebkitanimationend = (event) => log.push(event.type);
			handlers.onwebkittransitionend = (event) => log.push(event.type);
			document.body.dispatchEvent(new Event('webkitAnimationEnd', { bubbles: true }));
			document.body.dispatchEvent(new Event('webkitTransitionEnd', { bubbles: true }));
			return log;
		});
		expect(log).toEqual(['webkitAnimationEnd', 'webkitTransitionEnd']);
	});

	test('stop being called when the fragment is removed', async ({ page }) => {
		await fragmentContext.evaluate(() => {
			const page = parent.document;
			window.onresize = () => page.body.setAttribute('data-resized', '');
		});
		await page.evaluate(() => {
			document.querySelector('web-fragment')!.remove();
			window.dispatchEvent(new Event('resize'));
		});
		await expect(page.locator('body')).not.toHaveAttribute('data-resized');
	});
});

describe('reframed: handlers for events that the browser fires in the iframe', () => {
	test('window.onmessage gets messages for the fragment and for the page, once', async ({ page }) => {
		await fragmentContext.evaluate(() => {
			window.log = [];
			window.onmessage = (event) => window.log.push(event.data);
			window.postMessage('for the fragment');
		});
		await expect.poll(readLog).toEqual(['for the fragment']);
		// for example a message of a nested iframe, whose window.parent is the window of the page
		await page.evaluate(() => window.postMessage('for the page'));
		await expect.poll(readLog).toEqual(['for the fragment', 'for the page']);
	});

	test('window.onstorage is called once for a change in another window', async ({ page }) => {
		await fragmentContext.evaluate(() => {
			window.log = [];
			window.onstorage = (event) => window.log.push(`window.onstorage: ${event.key}`);
			window.onmessage = (event) => window.log.push(event.data);
			// apps dispatch the event for changes in their own window
			window.dispatchEvent(new StorageEvent('storage', { key: 'dispatched' }));
		});

		// The browser fires the event on the windows of the page and of the fragment.
		await page.evaluate(async () => {
			const otherWindow = document.body.appendChild(document.createElement('iframe')).contentWindow!;
			const pageGotEvent = new Promise((resolve) => window.addEventListener('storage', resolve, { once: true }));
			otherWindow.localStorage.setItem('changed', String(Math.random()));
			await pageGotEvent;
		});
		await expect.poll(readLog).toContain('window.onstorage: changed');
		// a second call for the same change would come before this
		await fragmentContext.evaluate(() => window.postMessage('done'));
		await expect.poll(readLog).toContain('done');
		expect(await readLog()).toEqual(['window.onstorage: dispatched', 'window.onstorage: changed', 'done']);
	});

	test("window.onerror gets the fragment's errors, and not those of the page", async ({ page }) => {
		// Registered first, so that it stops the error before the test fails on it
		await page.evaluate(() => window.addEventListener('error', (event) => event.preventDefault()));
		const log = await fragmentContext.evaluate(async () => {
			const log: unknown[][] = [];
			window.onerror = (...args) => {
				log.push([args.length, args[0], (args[4] as Error)?.message]);
				return true;
			};
			const nextTask = () => new Promise((resolve) => setTimeout(resolve, 20));
			setTimeout(() => {
				throw new Error('of the fragment');
			});
			await nextTask();
			(parent as Window).setTimeout('throw new Error("of the page")');
			await nextTask();
			const error = new Error('dispatched');
			window.dispatchEvent(new ErrorEvent('error', { message: 'dispatched', error, cancelable: true }));
			return log;
		});

		expect(log).toEqual([
			[5, expect.stringContaining('of the fragment'), 'of the fragment'],
			[5, 'dispatched', 'dispatched'],
		]);
	});
});

describe('reframed: event handlers of <body>', () => {
	test('<body onload> and <body onresize> are called on the window', async ({ page }) => {
		await expect.poll(readLog).toContain('body onload: load, true');
		expect(await readLog()).not.toContain('the handler that <body onload> replaces');

		await fragmentContext.evaluate(() => (window.log = []));
		await page.evaluate(() => window.dispatchEvent(new Event('resize')));
		expect(await readLog()).toEqual(['body onresize: resize, true']);
	});

	test('are the handlers of the window', async () => {
		const results = await fragmentContext.evaluate(() => {
			const handler = () => {};
			const { body } = document;
			const fromHtml = body.onresize === window.onresize && typeof body.onresize;

			body.onresize = handler;
			const setOnBody = window.onresize === handler;
			window.onstorage = handler;
			const setOnWindow = body.onstorage === handler;

			body.setAttribute('onresize', 'return "from attribute"');
			const setAttribute = (window.onresize as unknown as () => string)();
			body.removeAttribute('onresize');
			const removeAttribute = window.onresize;

			// other handlers belong to the element
			body.onclick = handler;
			const otherHandler = window.onclick;
			return { fromHtml, setOnBody, setOnWindow, setAttribute, removeAttribute, otherHandler };
		});

		expect(results).toEqual({
			fromHtml: 'function',
			setOnBody: true,
			setOnWindow: true,
			setAttribute: 'from attribute',
			removeAttribute: null,
			otherHandler: null,
		});
	});

	for (const tagName of ['body', 'frameset'] as const) {
		test(`of a new <${tagName}> are the handlers of the fragment's window, not of the page's`, async ({ page }) => {
			await page.evaluate(() => {
				window.onresize = function pageHandler() {};
			});
			const results = await fragmentContext.evaluate((tagName) => {
				const handler = () => {};
				const element = document.createElement(tagName);
				element.onresize = handler;
				const property = window.onresize === handler && element.onresize === handler;
				element.setAttribute('onresize', 'return "from attribute"');
				const attribute = (window.onresize as unknown as () => string)();
				element.removeAttribute('onresize');
				return { property, attribute, removed: window.onresize };
			}, tagName);

			expect(results).toEqual({ property: true, attribute: 'from attribute', removed: null });
			expect(await page.evaluate(() => window.onresize?.name)).toBe('pageHandler');
		});
	}

	// the gateway renames the <body> of a fragment
	const html = [
		`<wf-head><script>window.log = []; window.onresize = () => log.push('before');</script></wf-head>`,
		`<wf-body onresize="log.push('body')">`,
		`<script>onresize(); window.onresize = () => log.push('after');</script><p>the end</p></wf-body>`,
	];
	for (const chunks of [html, [html.join('')]]) {
		test(`are set between the scripts before and after the <body>, when they arrive in ${chunks.length} chunks`, async ({
			page,
		}) => {
			const { fragment, response } = await addStreamedFragment(page, '/reframed-event-handler-properties/');
			for (const chunk of chunks) await response.write(chunk);
			await response.close();
			await expect(fragment.getByText('the end')).toBeVisible();

			const streamedContext = await getFragmentContext(fragment);
			await streamedContext.evaluate(() => (window.onresize as unknown as () => void)());
			expect(await streamedContext.evaluate(() => window.log)).toEqual(['body', 'after']);
		});
	}
});
