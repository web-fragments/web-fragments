import { test, expect, type Frame, type Locator } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

// Apps in fragments, and the libraries they use, patch browser APIs like they do on a page of their own. Each patch must
// work for the fragment that made it, and must not affect the app shell or other fragments. See specs/fragment-patches.md.

declare global {
	interface Window {
		log: string[];
	}
}

/** An object whose methods and attributes a test patches by name. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Patchable = Record<string, any>;

let button: Locator;
let fragmentContext: Frame;
let otherFragmentContext: Frame;

beforeEach(async ({ page }) => {
	failOnBrowserErrors({ page });
	await page.goto('/fragment-monkey-patching/');
	const fragment = page.locator('web-fragment[fragment-id="test.fragment-monkey-patching"]');
	const otherFragment = page.locator('web-fragment[fragment-id="test.fragment-monkey-patching2"]');
	button = fragment.locator('#button');
	await expect(button).toBeVisible();
	await expect(otherFragment.locator('#button')).toBeVisible();
	fragmentContext = await getFragmentContext(fragment);
	otherFragmentContext = await getFragmentContext(otherFragment);
	for (const context of [page, fragmentContext, otherFragmentContext]) {
		await context.evaluate(() => void (window.log = []));
	}
});

test.describe('event objects', () => {
	/** Patches an event like Angular's event dispatcher does, see https://github.com/web-fragments/web-fragments/issues/400 */
	const addAngularLikeDispatcher = (name: string) => {
		document.body.addEventListener('click', (event) => {
			const stopPropagation = event.stopPropagation.bind(event);
			const value = () => {
				window.log.push(`stopped by ${name}`);
				stopPropagation();
			};
			Object.defineProperty(event, 'stopPropagation', { value });
			window.log.push(`${name} patched the event`);
		});
	};

	test('the app shell and a fragment can both patch the same event', async ({ page }) => {
		await fragmentContext.evaluate(addAngularLikeDispatcher, 'the fragment');
		await page.evaluate(addAngularLikeDispatcher, 'the app shell');
		await page.evaluate(() => window.addEventListener('click', (event) => event.stopPropagation()));
		// reframed also adds these to the app shell's window and document, where they run after the app shell patched the event
		await fragmentContext.evaluate(() => {
			window.addEventListener('click', (event) => window.log.push(`window: ${typeof event.stopPropagation}`));
			document.addEventListener('click', () => window.log.push('document'));
		});

		await button.click();
		expect(await fragmentContext.evaluate(() => window.log)).toEqual([
			'the fragment patched the event',
			'document',
			'window: function',
		]);
		expect(await page.evaluate(() => window.log)).toEqual([
			'the app shell patched the event',
			'stopped by the app shell',
		]);
	});

	test("a fragment's patches work in its later listeners, and the app shell doesn't see them", async ({ page }) => {
		await fragmentContext.evaluate(() => {
			const button = document.querySelector('#button')!;
			button.addEventListener('click', (event) => {
				const preventDefault = event.preventDefault;
				event.preventDefault = function () {
					window.log.push('preventDefault');
					preventDefault.call(this);
				};
				Object.defineProperties(event, { detail: { value: 'defineProperties' } });
				Reflect.defineProperty(event, 'timeStamp', { get: () => 'Reflect.defineProperty' });
			});
			button.addEventListener('click', (event) => {
				// not a patch, but information for whoever handles the event next
				(event as Event & { handledBy?: string }).handledBy = 'the fragment';
			});
			// a listener object, on the document, whose listeners reframed adds elsewhere
			document.addEventListener('click', {
				handleEvent(event: MouseEvent) {
					event.preventDefault();
					window.log.push(`${event.detail}, ${event.timeStamp}`);
				},
			});
		});
		await page.evaluate(() => {
			document.addEventListener('click', (event) => {
				window.log.push(
					`own properties: ${Object.getOwnPropertyNames(event)
						.filter((key) => key !== 'isTrusted')
						.join()}`,
					`defaultPrevented: ${event.defaultPrevented}`,
					`detail: ${event.detail}`,
				);
			});
		});

		await button.click();
		expect(await fragmentContext.evaluate(() => window.log)).toEqual([
			'preventDefault',
			'defineProperties, Reflect.defineProperty',
		]);
		expect(await page.evaluate(() => window.log)).toEqual([
			'own properties: handledBy',
			'defaultPrevented: true',
			'detail: 1',
		]);
	});

	test("the app shell doesn't see a fragment's patches after the event was dispatched", async ({ page }) => {
		await fragmentContext.evaluate(() => {
			document.querySelector('#button')!.addEventListener('click', (event) => {
				Object.defineProperty(event, 'type', { value: 'patched type' });
			});
		});
		await page.evaluate(() => {
			document.addEventListener('click', (event) => setTimeout(() => window.log.push(event.type), 50));
		});
		await button.click();
		await expect.poll(() => page.evaluate(() => window.log)).toEqual(['click']);
	});

	// Stimulus does this, for example
	test("a fragment's patches stay on the events that only the fragment gets", async () => {
		const names = await fragmentContext.evaluate(async () => {
			const names: string[] = [];
			const targets = {
				xhr: new XMLHttpRequest(),
				signal: new AbortController().signal,
				own: new EventTarget(),
				window,
			};
			for (const [name, target] of Object.entries(targets)) {
				// window's `load` event is one that Web Fragments keeps in the fragment realm
				const event = new Event(name === 'window' ? 'load' : 'test');
				target.addEventListener(event.type, (event) => {
					event.preventDefault = function patched() {};
				});
				target.dispatchEvent(event);
				await Promise.resolve();
				names.push(`${name}: ${event.preventDefault.name}`);
			}
			return names;
		});
		expect(names).toEqual(['xhr: patched', 'signal: patched', 'own: patched', 'window: patched']);
	});

	test('the app shell and a fragment can both use a library that marks the events it patched', async ({ page }) => {
		const useLibrary = () => {
			document.body.addEventListener('click', (event) => {
				if (!('stopped' in event)) {
					const { stopImmediatePropagation } = event;
					Object.assign(event, {
						stopped: false,
						stopImmediatePropagation(this: Event & { stopped: boolean }) {
							this.stopped = true;
							stopImmediatePropagation.call(this);
						},
					});
				}
				window.log.push(event.stopImmediatePropagation.name, String((event as Event & { stopped?: boolean }).stopped));
				event.stopImmediatePropagation();
				window.log.push(String((event as Event & { stopped?: boolean }).stopped));
			});
		};
		await page.evaluate(useLibrary);
		await fragmentContext.evaluate(() => {
			document.querySelector('#button')!.addEventListener('click', (event) => {
				Object.assign(event, { stopped: false, stopImmediatePropagation() {} });
			});
		});
		await button.click();
		expect(await page.evaluate(() => window.log)).toEqual(['stopImmediatePropagation', 'false', 'true']);
	});

	test("the app shell's listeners on an element that a fragment created don't see the fragment's patches", async ({
		page,
	}) => {
		// an element with a dash in its name belongs to the fragment's realm
		await fragmentContext.evaluate(() => {
			const element = document.createElement('my-element');
			element.textContent = 'my element';
			element.addEventListener('click', (event) => {
				event.stopPropagation = function byFragment() {};
			});
			document.body.append(element);
		});
		const element = page.locator('web-fragment[fragment-id="test.fragment-monkey-patching"] my-element');
		await element.evaluate((element) => {
			element.addEventListener('click', (event) => {
				window.log.push(event.stopPropagation.name);
				event.preventDefault = function byAppShell() {};
			});
			document.addEventListener('click', (event) => window.log.push(event.preventDefault.name));
		});
		await element.click();
		expect(await page.evaluate(() => window.log)).toEqual(['stopPropagation', 'byAppShell']);
	});

	test("patches of an event's target and path work in listeners on the window and document", async ({ page }) => {
		await fragmentContext.evaluate(() => {
			document.body.addEventListener('keydown', (event) => {
				Object.defineProperty(event, 'target', { value: 'patched target' });
				const { composedPath } = event;
				event.composedPath = () => composedPath.call(event).slice(0, 1);
			});
			window.addEventListener('keydown', (event) => {
				window.log.push(event.target as unknown as string, String(event.composedPath().length));
			});
		});
		// the focus is on the app shell's body
		await page.keyboard.press('x');
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['patched target', '1']);
	});

	test("the app shell's patches are kept when a fragment patches the same event", async ({ page }) => {
		await page.evaluate(() => {
			const patch = (event: Event) => {
				event.stopPropagation = function stopByAppShell() {};
			};
			document.addEventListener('click', patch, true);
			document.addEventListener('click', (event) => window.log.push(event.stopPropagation.name));
		});
		await fragmentContext.evaluate(() => {
			const button = document.querySelector('#button')!;
			button.addEventListener('click', (event) => {
				event.stopPropagation = function stopByFragment() {};
			});
			document.addEventListener('click', (event) => window.log.push(event.stopPropagation.name));
		});
		await button.click();
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['stopByFragment']);
		expect(await page.evaluate(() => window.log)).toEqual(['stopByAppShell']);
	});

	test("a fragment's patches don't reach other fragments", async ({ page }) => {
		for (const context of [fragmentContext, otherFragmentContext]) {
			await context.evaluate(() => {
				window.addEventListener('keydown', (event) => {
					window.log.push(String(Object.hasOwn(event, 'stopPropagation')));
					Object.defineProperty(event, 'stopPropagation', { value: () => {} });
				});
			});
		}
		await page.keyboard.press('x');
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['false']);
		expect(await otherFragmentContext.evaluate(() => window.log)).toEqual(['false']);
	});

	test('listeners are added once and can be removed', async () => {
		await fragmentContext.evaluate(() => {
			const button = document.querySelector('#button')!;
			const listener = () => window.log.push('function');
			const listenerObject = { handleEvent: () => window.log.push('object') };
			for (const type of ['click', 'click', 'removed']) {
				button.addEventListener(type, listener);
				button.addEventListener(type, listenerObject);
			}
			button.removeEventListener('removed', listener);
			button.removeEventListener('removed', listenerObject);
			button.dispatchEvent(new Event('removed'));
		});
		await button.click();
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['function', 'object']);
	});

	test("errors in a fragment's listeners are reported to the fragment", async ({ page }) => {
		await page.evaluate(() => {
			window.onerror = () => void window.log.push('app shell');
		});
		await fragmentContext.evaluate(() => {
			window.onerror = (message) => {
				window.log.push((message as string).replace(/^.*Error: /, ''));
				return true;
			};
			for (const target of [document.querySelector('#button')!, window]) {
				target.addEventListener('click', () => {
					throw new Error(target === window ? 'window' : 'button');
				});
			}
		});
		await button.click();
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['button', 'window']);
		expect(await page.evaluate(() => window.log)).toEqual([]);
	});

	test("a fragment's listeners on the app shell's elements stop with the fragment", async ({ page, browserName }) => {
		test.skip(browserName === 'webkit', 'WebKit keeps calling the listeners of a removed iframe');
		await fragmentContext.evaluate(() => {
			const log = window.parent.log;
			window.parent.document.querySelector('h1')!.addEventListener('click', () => log.push('fragment'));
		});
		const heading = page.locator('h1');
		await heading.click();
		await page.evaluate(() => {
			document.querySelector('web-fragment[fragment-id="test.fragment-monkey-patching"]')!.remove();
			window.log.push('removed');
		});
		await heading.click();
		expect(await page.evaluate(() => window.log)).toEqual(['fragment', 'removed']);
	});

	test('window.event is set for listeners outside of the DOM', async ({ browserName }) => {
		test.skip(
			browserName === 'firefox',
			'Firefox sets it on the window of the code that calls the native addEventListener()',
		);
		await fragmentContext.evaluate(() => {
			window.addEventListener('popstate', (event) => window.log.push(String(window.event === event)));
			window.dispatchEvent(new PopStateEvent('popstate'));
		});
		expect(await fragmentContext.evaluate(() => window.log)).toEqual(['true']);
	});

	test('Object.defineProperty() looks native to libraries', async () => {
		expect(
			await fragmentContext.evaluate(() =>
				[Object.defineProperty, Object.defineProperties, Reflect.defineProperty].map((method) => [
					// the check of lodash
					/^function.*?\(\) \{\s*\[native code\]\s*\}$/.test(String(method)),
					method.name,
					method.length,
				]),
			),
		).toEqual([
			[true, 'defineProperty', 3],
			[true, 'defineProperties', 2],
			[true, 'defineProperty', 3],
		]);
	});

	test('defining properties of other objects works as before', async () => {
		expect(
			await fragmentContext.evaluate(() => {
				const object = Object.defineProperties(Object.defineProperty({}, 'a', { value: 1 }), { b: { value: 2 } });
				const descriptors = Object.values(Object.getOwnPropertyDescriptors(object));
				const throws = (define: () => unknown) => {
					try {
						define();
						return false;
					} catch (error) {
						return error instanceof TypeError;
					}
				};
				return {
					configurable: descriptors.map(({ configurable }) => configurable),
					redefine: throws(() => Object.defineProperty(object, 'a', { value: 2 })),
					redefineWithReflect: Reflect.defineProperty(object, 'a', { value: 2 }),
					lockedEventProperty: throws(() => Object.defineProperty(new Event('x'), 'isTrusted', { value: true })),
					invalidDescriptor: throws(() => Object.defineProperty(new Event('x'), 'type', null as never)),
				};
			}),
		).toEqual({
			configurable: [false, false],
			redefine: true,
			redefineWithReflect: false,
			lockedEventProperty: true,
			invalidDescriptor: true,
		});
	});
});

for (const prototype of ['EventTarget', 'the object itself'] as const) {
	test(`a fragment can patch addEventListener() and removeEventListener() on ${prototype}`, async ({ page }) => {
		const results = await fragmentContext.evaluate((prototype) => {
			const calls: string[] = [];
			const names = new Map<unknown, string>([
				[window, 'window'],
				[document, 'document'],
				[document.documentElement, 'html'],
				[document.body, 'body'],
				[document.querySelector('#button'), 'button'],
			]);
			const listener = (event: Event) => calls.push(`${event.type} on ${names.get(event.currentTarget)}`);
			for (const target of names.keys() as Iterable<EventTarget>) {
				for (const method of ['addEventListener', 'removeEventListener'] as const) {
					const owner = (prototype === 'EventTarget' ? EventTarget.prototype : target) as Patchable;
					if (owner[method].isPatch) continue;
					const original = owner[method];
					owner[method] = function (this: Patchable, type: string, patchedListener: unknown, ...rest: unknown[]) {
						calls.push(`${method} on ${names.get(this)}: ${patchedListener === listener}`);
						// libraries keep their own records on the target
						this.patchedBy = 'the fragment';
						return original.call(this, type, patchedListener, ...rest);
					};
					owner[method].isPatch = true;
				}
				target.addEventListener('test', listener);
				target.dispatchEvent(new Event('test'));
				target.removeEventListener('test', listener);
				target.dispatchEvent(new Event('test'));
			}
			return calls;
		}, prototype);
		expect(results).toEqual(
			['window', 'document', 'html', 'body', 'button'].flatMap((name) => [
				`addEventListener on ${name}: true`,
				`test on ${name}`,
				`removeEventListener on ${name}: true`,
			]),
		);
		expect(
			await page.evaluate(() =>
				[window, document, document.documentElement, document.body].map((target) => 'patchedBy' in target),
			),
		).toEqual([false, false, false, false]);
	});
}

test('a listener object can listen on several targets, and its handleEvent() method can be replaced', async () => {
	await fragmentContext.evaluate(() => {
		class Listener {
			constructor(private name: string) {}
			handleEvent(event: Event) {
				const target = event.currentTarget === window ? 'window' : 'document';
				window.log.push(`${this.name} on ${target}`);
			}
		}
		const first = new Listener('first');
		const second = new Listener('second');
		window.addEventListener('test', first);
		document.addEventListener('test', first);
		document.addEventListener('test', second);
		second.handleEvent = () => window.log.push('replaced');
		document.dispatchEvent(new Event('test', { bubbles: true }));
	});
	expect(await fragmentContext.evaluate(() => window.log)).toEqual([
		'first on document',
		'replaced',
		'first on window',
	]);
});

test("a fragment's patches from before its html is parsed don't affect how Web Fragments runs it", async () => {
	expect(
		await fragmentContext.evaluate(() => ({
			// the fragment's patch would have dropped the script
			parserBlockingScriptRan: (window as unknown as Patchable).parserBlockingScriptRan,
			appended: (window as unknown as Patchable).appended,
			body: document.body.addEventListener.name,
		})),
	).toEqual({ parserBlockingScriptRan: true, appended: undefined, body: 'addEventListener' });
	await expect.poll(() => fragmentContext.evaluate(() => document.readyState)).toBe('complete');
});

test("Web Fragments doesn't run scripts through the methods that a fragment patched", async () => {
	const result = await fragmentContext.evaluate(async () => {
		const calls: string[] = [];
		const patched: [object, string[]][] = [
			[
				Element.prototype,
				['getAttribute', 'setAttribute', 'setAttributeNS', 'setAttributeNode', 'removeAttribute', 'append'],
			],
			[Node.prototype, ['appendChild', 'insertBefore', 'cloneNode']],
			[Document.prototype, ['importNode', 'createElementNS']],
			[EventTarget.prototype, ['dispatchEvent']],
		];
		for (const [prototype, methods] of patched) {
			for (const method of methods) {
				const native = (prototype as Patchable)[method];
				(prototype as Patchable)[method] = function (...args: unknown[]) {
					calls.push(method);
					return native.apply(this, args);
				};
			}
		}
		const loaded = (script: HTMLScriptElement) => new Promise((resolve) => (script.onload = resolve));
		const src = '/fragment-monkey-patching/parser-blocking.js';

		const inline = document.createElement('script');
		inline.textContent = 'window.inlineScriptRan = true';
		document.body.append(inline);

		const external = document.createElement('script');
		external.src = src;
		document.body.append(external);
		await loaded(external);

		// a script that is connected first gets its attributes later
		const empty = document.createElement('script');
		document.body.append(empty);
		empty.setAttribute('crossorigin', 'anonymous');
		empty.src = src;
		await loaded(empty);
		return { calls, inlineScriptRan: (window as unknown as Patchable).inlineScriptRan };
	});
	expect(result).toEqual({ calls: [], inlineScriptRan: true });
});

test('the methods that Web Fragments replaces look like the native ones', async ({ context }) => {
	const describeMethods = () =>
		[
			...['createElement', 'createElementNS', 'querySelector', 'getElementById', 'createTreeWalker', 'write'].map(
				(name) => (Document.prototype as Patchable)[name],
			),
			...['insertNode', 'surroundContents'].map((name) => (Range.prototype as Patchable)[name]),
			DocumentFragment.prototype.append,
			Navigator.prototype.sendBeacon,
			EventTarget.prototype.addEventListener,
			EventTarget.prototype.removeEventListener,
			window.matchMedia,
			MutationObserver,
			CSSStyleSheet,
		].map((method) => [method.name, method.length, Object.getPrototypeOf(method) === Function.prototype]);
	// a blank page, because Web Fragments also replaces methods of the app shell
	const blankPage = await context.newPage();
	// the constructors of the fragment inherit from those of the app shell
	const native = (await blankPage.evaluate(describeMethods)).map(([name, length, isOfRealm]) => [
		name,
		length,
		['MutationObserver', 'CSSStyleSheet'].includes(name as string) ? false : isOfRealm,
	]);
	expect(await fragmentContext.evaluate(describeMethods)).toEqual(native);
});

test("a fragment can mark functions as patched without affecting others' functions", async ({ page }) => {
	const markedMethods = () =>
		[
			Node.prototype.appendChild,
			Element.prototype.append,
			CharacterData.prototype.after,
			EventTarget.prototype.addEventListener,
		].filter((method) => 'marked' in method).length;
	await fragmentContext.evaluate(() => {
		for (const method of [
			Node.prototype.appendChild,
			Element.prototype.append,
			CharacterData.prototype.after,
			EventTarget.prototype.addEventListener,
		]) {
			Object.assign(method, { marked: true });
		}
	});
	expect(await fragmentContext.evaluate(markedMethods)).toBe(4);
	expect(await page.evaluate(markedMethods)).toBe(0);
	expect(await otherFragmentContext.evaluate(markedMethods)).toBe(0);
});

test('Web Fragments locks no property of the window and document of a fragment', async () => {
	const locked = await fragmentContext.evaluate(() => {
		const iframe = document.createElement('iframe');
		document.body.append(iframe);
		const lockedKeys = (object: object) =>
			Object.entries(Object.getOwnPropertyDescriptors(object))
				.filter(([, { configurable }]) => !configurable)
				.map(([key]) => key);
		const nativeKeys = [...lockedKeys(iframe.contentWindow!), ...lockedKeys(iframe.contentDocument!)];
		const elements = [document.documentElement, document.head, document.body];
		const keys = [window, document, ...elements, (window as unknown as Patchable).earlyStyleSheet].flatMap(lockedKeys);
		iframe.remove();
		return keys.filter((key) => !nativeKeys.includes(key));
	});
	expect(locked).toEqual([]);

	expect(
		await fragmentContext.evaluate(() => {
			Object.defineProperty(Element, Symbol.hasInstance, { value: () => 'patched', configurable: true });
			return ({} as unknown) instanceof Element;
		}),
	).toBe(true);
});

for (const [where, patchPrototype] of [
	['the prototype', true],
	['the object itself', false],
] as const) {
	test(`a fragment can patch members of document, window and navigator on ${where}`, async ({ page }) => {
		const patched = await fragmentContext.evaluate((patchPrototype) => {
			const results: Record<string, unknown> = {};
			const patchMethod = (object: Patchable, prototype: object, method: string, ...args: unknown[]) => {
				const target = (patchPrototype ? prototype : object) as Patchable;
				const original = target[method];
				let calls = 0;
				const patch = function (this: unknown, ...args: unknown[]) {
					calls++;
					return original.apply(this, args);
				};
				target[method] = patch;
				const result = object[method](...args);
				results[method] = object[method] === patch && calls === 1 ? 'patched' : 'ignored';
				return result;
			};
			const patchGetter = (object: Patchable, prototype: object, attribute: string) => {
				const { get, set } = Object.getOwnPropertyDescriptor(prototype, attribute)!;
				Object.defineProperty(patchPrototype ? prototype : object, attribute, {
					get() {
						return ['patched', get!.call(this)];
					},
					set,
					configurable: true,
				});
				const value = object[attribute];
				results[attribute] = Array.isArray(value) && value[0] === 'patched' ? 'patched' : 'ignored';
				return value[1];
			};

			// the originals that the patches call still see the fragment's DOM
			const button = patchMethod(document as unknown as Patchable, Document.prototype, 'querySelector', '#button');
			results.button = button?.textContent;
			patchMethod(document as unknown as Patchable, Document.prototype, 'getElementById', 'button');
			patchMethod(document as unknown as Patchable, Document.prototype, 'querySelectorAll', 'button');
			patchMethod(document as unknown as Patchable, Document.prototype, 'createElement', 'div');
			patchMethod(
				document as unknown as Patchable,
				Document.prototype,
				'createElementNS',
				'http://www.w3.org/2000/svg',
				'svg',
			);
			patchMethod(document as unknown as Patchable, Document.prototype, 'createTextNode', 'text');
			patchMethod(document as unknown as Patchable, Document.prototype, 'createTreeWalker', document);
			patchMethod(document as unknown as Patchable, Node.prototype, 'hasChildNodes');
			patchMethod(document as unknown as Patchable, EventTarget.prototype, 'dispatchEvent', new Event('test'));
			results.body = patchGetter(document as unknown as Patchable, Document.prototype, 'body').tagName;
			patchGetter(document as unknown as Patchable, Document.prototype, 'activeElement');
			patchGetter(document as unknown as Patchable, Document.prototype, 'title');
			patchGetter(document as unknown as Patchable, Node.prototype, 'firstChild');
			patchGetter(navigator as unknown as Patchable, Navigator.prototype, 'userAgent');
			patchMethod(navigator as unknown as Patchable, Navigator.prototype, 'sendBeacon', '/fragment-monkey-patching/');
			return results;
		}, patchPrototype);
		const { button, body, ...members } = patched;
		expect(button).toBe('click me');
		expect(body).toBe('BODY');
		expect(Object.entries(members).filter(([, result]) => result !== 'patched')).toEqual([]);

		for (const context of [page, otherFragmentContext]) {
			expect(
				await context.evaluate(() => [
					document.querySelector('h1, h2')!.tagName,
					typeof document.title,
					typeof navigator.userAgent,
					// a patch would be an anonymous function, or named "patch"
					navigator.sendBeacon.name,
					Object.getOwnPropertyNames(navigator),
				]),
			).toEqual([context === page ? 'H1' : 'H2', 'string', 'string', 'sendBeacon', []]);
		}
	});
}

test('a fragment can patch constructors that it shares with the app shell', async ({ page }) => {
	const results = await fragmentContext.evaluate(() => {
		const calls: string[] = [];
		const patch = (prototype: object, method: string) => {
			const original = Object.getOwnPropertyDescriptor(prototype, method)!.value;
			(prototype as Patchable)[method] = function (...args: unknown[]) {
				calls.push(`${this.constructor.name}.${method}`);
				return original.apply(this, args);
			};
		};
		const observers = { IntersectionObserver, MutationObserver, ResizeObserver };
		for (const Observer of Object.values(observers)) {
			patch(Observer.prototype, 'observe');
			new Observer(() => {}).observe(document.body, { childList: true } as object);
		}
		patch(CSSStyleSheet.prototype, 'replaceSync');
		const styleSheet = new CSSStyleSheet();
		styleSheet.replaceSync('#button { color: rgb(1, 2, 3) }');
		document.adoptedStyleSheets = [styleSheet];
		const style = document.createElement('style');
		document.head.append(style);
		return {
			calls,
			instances: [
				styleSheet instanceof CSSStyleSheet,
				style.sheet instanceof CSSStyleSheet,
				{} instanceof CSSStyleSheet,
			],
		};
	});
	expect(results).toEqual({
		calls: [
			'IntersectionObserver.observe',
			'MutationObserver.observe',
			'ResizeObserver.observe',
			'CSSStyleSheet.replaceSync',
		],
		instances: [true, true, false],
	});

	await expect(button).toHaveCSS('color', 'rgb(1, 2, 3)');

	const names = () => [
		...[IntersectionObserver, MutationObserver, ResizeObserver].map(({ prototype }) => prototype.observe.name),
		CSSStyleSheet.prototype.replaceSync.name,
	];
	for (const context of [page, otherFragmentContext]) {
		expect(await context.evaluate(names)).toEqual(['observe', 'observe', 'observe', 'replaceSync']);
	}
});

test('a fragment can patch the prototypes of objects that Web Fragments gets from the app shell', async ({ page }) => {
	expect(
		await fragmentContext.evaluate(() => {
			const calls: string[] = [];
			const patch = (prototype: object, method: string) => {
				const original = (prototype as Patchable)[method];
				(prototype as Patchable)[method] = function (...args: unknown[]) {
					calls.push(method);
					return original.apply(this, args);
				};
			};
			// like session recorders do to see the rules of CSS-in-JS libraries
			patch(CSSStyleSheet.prototype, 'insertRule');
			const style = document.createElement('style');
			document.head.append(style);
			style.sheet!.insertRule('#button { color: rgb(1, 2, 3) }');
			document.querySelector('style')!.sheet!.insertRule('#button { width: 200px }');
			document.styleSheets[0].insertRule('#button { height: 100px }');

			patch(Range.prototype, 'selectNode');
			document.createRange().selectNode(document.body);
			patch(TreeWalker.prototype, 'nextNode');
			document.createTreeWalker(document).nextNode();
			patch(NodeIterator.prototype, 'nextNode');
			document.createNodeIterator(document).nextNode();
			patch(MediaQueryList.prototype, 'addListener');
			matchMedia('(min-width: 1px)').addListener(() => {});
			return calls;
		}),
	).toEqual(['insertRule', 'insertRule', 'insertRule', 'selectNode', 'nextNode', 'nextNode', 'addListener']);
	await expect(button).toHaveCSS('color', 'rgb(1, 2, 3)');
	await expect(button).toHaveCSS('width', '200px');
	await expect(button).toHaveCSS('height', '100px');

	for (const context of [page, otherFragmentContext]) {
		expect(await context.evaluate(() => CSSStyleSheet.prototype.insertRule.name)).toBe('insertRule');
	}
});

test('a fragment has its own visualViewport, which follows that of the app shell', async ({ page }) => {
	const height = await page.evaluate(() => visualViewport!.height);
	await fragmentContext.evaluate(() => {
		visualViewport!.addEventListener('resize', (event) => {
			window.log.push(`listener: ${event.target === visualViewport}`);
		});
		visualViewport!.onresize = () => window.log.push(`handler: ${visualViewport!.width}`);
	});
	await page.setViewportSize({ width: 600, height });
	await expect.poll(() => fragmentContext.evaluate(() => window.log)).toEqual(['listener: true', 'handler: 600']);

	await fragmentContext.evaluate(() => {
		Object.defineProperty(visualViewport, 'height', { get: () => 1, configurable: true });
		Object.defineProperty(VisualViewport.prototype, 'width', { get: () => 2, configurable: true });
	});
	const size = () => [visualViewport!.width, visualViewport!.height];
	expect(await fragmentContext.evaluate(size)).toEqual([2, 1]);
	expect(await page.evaluate(size)).toEqual([600, height]);
	expect(await otherFragmentContext.evaluate(size)).toEqual([600, height]);
});

test('a fragment can replace the window properties that the browser lets a page replace', async ({ page }) => {
	const before = await page.evaluate(() => innerWidth);
	expect(await fragmentContext.evaluate(() => innerWidth)).toBe(before);
	await step('by assignment', async () => {
		expect(
			await fragmentContext.evaluate(() => {
				(window as { innerWidth: number }).innerWidth = 1;
				return innerWidth;
			}),
		).toBe(1);
	});
	await step('with defineProperty', async () => {
		const define = () => void Object.defineProperty(window, 'innerHeight', { value: 2, configurable: true });
		await fragmentContext.evaluate(define);
		expect(await fragmentContext.evaluate(() => innerHeight)).toBe(2);
	});
	expect(await page.evaluate(() => innerWidth)).toBe(before);
	expect(await otherFragmentContext.evaluate(() => innerWidth)).toBe(before);
});

test("documents that a fragment creates keep the browser's own behavior", async () => {
	const result = await fragmentContext.evaluate(() => {
		const other = document.implementation.createHTMLDocument('other');
		other.body.innerHTML = '<p>other</p>';
		other.title = 'new title';
		const body = other.createElement('body');
		other.body = body;
		return [
			other.title,
			other.querySelector('#button'),
			other.body === body,
			other.createElement('p').ownerDocument === other,
		];
	});
	expect(result).toEqual(['new title', null, true, true]);
});
