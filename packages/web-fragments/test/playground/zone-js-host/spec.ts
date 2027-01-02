import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { build } from 'vite';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		hostZoneLog: string[];
		listenFromHost(target: EventTarget, label: string): () => void;
		removeHostListener(): void;
		addListeners(): void;
		removeListeners(): void;
		listenVia(addListener: (listener: () => void) => void, label: string): void;
		zoneLoadedBeforeClient: boolean;
	}
}

const fragmentButtons = ['early-button', 'parsed-button', 'cloned-button', 'created-button'];

/**
 * Opens a host page with the web-fragments client at the top of <head>, where a gateway that injects the client puts it,
 * so that it runs before all of the host page's scripts. The client is one self-contained bundle.
 */
async function openHostPageWithInjectedClient(page: Page, scriptAttributes: string) {
	const output = await build({
		configFile: false,
		logLevel: 'silent',
		resolve: { alias: { 'web-fragments': fileURLToPath(new URL('../../../src/elements/', import.meta.url)) } },
		build: {
			write: false,
			lib: {
				entry: fileURLToPath(new URL('../zone-js-host-injected-client/client.ts', import.meta.url)),
				formats: ['iife'],
				name: 'webFragmentsClient',
			},
		},
	});
	const client = (output as { output: { code: string }[] }[])[0].output[0].code;

	await page.route('/injected-client.js', (route) => route.fulfill({ contentType: 'text/javascript', body: client }));
	await page.route('/zone-js-host-injected-client/', async (route) => {
		const request = route.request();
		// the fragment's iframe and its requests use the same URL
		if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return route.continue();
		// Chromium's intercepted requests lack the header that the gateway recognizes document requests by
		const response = await route.fetch({ headers: { ...request.headers(), 'sec-fetch-dest': 'document' } });
		const html = await response.text();
		const script = `<script ${scriptAttributes} src="/injected-client.js"></script>`;
		await route.fulfill({ response, body: html.replace('<head>', `<head>${script}`) });
	});

	await page.goto('/zone-js-host-injected-client/');
	expect(await page.evaluate(() => window.zoneLoadedBeforeClient)).toBe(false);
}

// An Angular host app and an Angular fragment each load zone.js, and each must run its own listeners in its own zones,
// whichever of the two a listener's target belongs to.
for (const { order, openHostPage } of [
	{ order: "the host's zone.js loads first", openHostPage: (page: Page) => page.goto('/zone-js-host/') },
	{
		order: "the fragment loads before the host's zone.js",
		openHostPage: (page: Page) => page.goto('/zone-js-host/#fragment-first'),
	},
	{
		order: "an injected module loads web-fragments before the host's zone.js",
		openHostPage: (page: Page) => openHostPageWithInjectedClient(page, 'type="module"'),
	},
	{
		order: "an injected blocking script loads web-fragments before the host's zone.js",
		openHostPage: (page: Page) => openHostPageWithInjectedClient(page, ''),
	},
]) {
	test(`host and fragment listeners run in their own zones when ${order}`, async ({ page }) => {
		await openHostPage(page);

		const fragment = page.locator('web-fragment');
		await expect(fragment.getByRole('heading')).toBeVisible();
		const fragmentContext = await getFragmentContext(fragment);
		await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);
		await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);
		await fragmentContext.evaluate(() => window.addListeners());

		await step("fragment listeners run in the fragment's zone", async () => {
			for (const id of fragmentButtons) await fragment.locator(`#${id}`).click();
			expect(await fragmentContext.evaluate(() => window.zoneLog)).toEqual(
				fragmentButtons.flatMap((id) => [`${id}: app`, 'document: app', 'window: app']),
			);
		});

		await step("host listeners run in the host's zone, also on elements inside the fragment", async () => {
			await fragment.locator('#parsed-button').evaluate((button) => {
				window.removeHostListener = window.listenFromHost(button, 'fragment button');
			});
			await page.evaluate(() => {
				window.listenFromHost(document.getElementById('host-button')!, 'host button');
				window.listenFromHost(document.querySelector('web-fragment')!, '<web-fragment>');
				window.listenFromHost(document, 'document');
				window.listenFromHost(window, 'window');
			});

			await page.locator('#host-button').click();
			await fragment.locator('#parsed-button').click();
			expect(await page.evaluate(() => window.hostZoneLog)).toEqual([
				'host button: host-app',
				'document: host-app',
				'window: host-app',
				'fragment button: host-app',
				'<web-fragment>: host-app',
				'document: host-app',
				'window: host-app',
			]);
		});

		await step('removeEventListener removes the listeners of both', async () => {
			await page.evaluate(() => {
				window.hostZoneLog.length = 0;
				window.removeHostListener();
			});
			await fragmentContext.evaluate(() => {
				window.zoneLog.length = 0;
				window.removeListeners();
			});
			for (const id of fragmentButtons) await fragment.locator(`#${id}`).click();
			expect(await fragmentContext.evaluate(() => window.zoneLog)).toEqual([]);
			expect(await page.evaluate(() => window.hostZoneLog)).toEqual(
				fragmentButtons.flatMap(() => ['<web-fragment>: host-app', 'document: host-app', 'window: host-app']),
			);
		});
	});
}

for (const { order, seenByFragment } of [
	// like on a page without fragments, whoever comes later sees the host's patch
	{ order: ['host', 'fragment'], seenByFragment: 'patchedByHost' },
	{ order: ['fragment', 'host'], seenByFragment: 'stopPropagation' },
] as const) {
	test(`event patches stay in the realm that made them when the ${order[0]} listens first`, async ({ page }) => {
		await page.goto('/zone-js-host/');
		const fragment = page.locator('web-fragment');
		await expect(fragment.getByRole('heading')).toBeVisible();
		const fragmentContext = await getFragmentContext(fragment);
		await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);
		await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);

		const patchEvents = (name: string) => {
			const log: string[] = [];
			Object.assign(window, { patchLog: log });
			window.addEventListener('keydown', (event) => {
				log.push(event.stopPropagation.name);
				Object.defineProperty(event, 'stopPropagation', { value: { [name]() {} }[name], configurable: true });
			});
			window.addEventListener('keydown', (event) => log.push(event.stopPropagation.name));
		};
		const patches = {
			host: () => page.evaluate(patchEvents, 'patchedByHost'),
			fragment: () => fragmentContext.evaluate(patchEvents, 'patchedByFragment'),
		};
		for (const patch of order) await patches[patch]();
		// the focus is on the host's body
		await page.keyboard.press('x');
		const patchLog = () => (window as unknown as { patchLog: string[] }).patchLog;
		expect(await fragmentContext.evaluate(patchLog)).toEqual([seenByFragment, 'patchedByFragment']);
		expect(await page.evaluate(patchLog)).toEqual(['stopPropagation', 'patchedByHost']);
	});
}

test("the fragment's zone.js can patch the constructors that the host's zone.js patched", async ({ page }) => {
	await page.goto('/zone-js-host/');
	const fragment = page.locator('web-fragment');
	await expect(fragment.getByRole('heading')).toBeVisible();
	const fragmentContext = await getFragmentContext(fragment);
	await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);
	expect(
		await fragmentContext.evaluate(
			() =>
				new Promise((resolve) => {
					new MutationObserver((mutations) => resolve(mutations.length)).observe(document.body, { attributes: true });
					document.body.setAttribute('data-test', '');
				}),
		),
	).toBe(1);
});

test('the host page can replace addEventListener() and removeEventListener() after a fragment is created', async ({
	page,
}) => {
	await page.goto('/zone-js-host/#fragment-first');
	await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);

	const result = await page.evaluate(() => {
		const calls: string[] = [];
		const wrap = (target: EventTarget, label: string) => {
			for (const methodName of ['addEventListener', 'removeEventListener'] as const) {
				const original = target[methodName];
				target[methodName] = function (this: EventTarget, ...args: Parameters<typeof original>) {
					calls.push(`${label} ${methodName}`);
					return original.apply(this, args);
				};
			}
		};
		const button = document.getElementById('host-button')!;
		const addListenerAndClick = (target: HTMLElement) => {
			const listener = () => calls.push('listener');
			target.addEventListener('click', listener);
			target.click();
			target.removeEventListener('click', listener);
			target.click();
			return calls.splice(0);
		};

		wrap(EventTarget.prototype, 'first');
		wrap(EventTarget.prototype, 'second');
		const prototypeWrapped = addListenerAndClick(button);

		wrap(button, 'own');
		const instanceWrapped = addListenerAndClick(button);
		const otherElement = addListenerAndClick(document.createElement('button'));
		return { prototypeWrapped, instanceWrapped, otherElement, own: Object.keys(button) };
	});

	const prototypeCalls = [
		'second addEventListener',
		'first addEventListener',
		'listener',
		'second removeEventListener',
		'first removeEventListener',
	];
	expect(result).toEqual({
		prototypeWrapped: prototypeCalls,
		instanceWrapped: ['own addEventListener', ...prototypeCalls.toSpliced(3, 0, 'own removeEventListener')],
		otherElement: prototypeCalls,
		own: expect.arrayContaining(['addEventListener', 'removeEventListener']),
	});
});

test('the host page can restore the original addEventListener() and removeEventListener() after replacing them', async ({
	page,
}) => {
	await page.goto('/zone-js-host/#fragment-first');
	await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);

	const result = await page.evaluate(() =>
		(['addEventListener', 'removeEventListener'] as const).map((methodName) => {
			// Each layer of the patch looks up the listener's prototype. The host's zone.js wraps the patch, so there can be two.
			const countLayers = () => {
				let layers = 0;
				const listener = new Proxy(() => {}, {
					getPrototypeOf(target) {
						layers++;
						return Reflect.getPrototypeOf(target);
					},
				});
				document.getElementById('host-button')![methodName]('click', listener);
				return layers;
			};

			const firstMethod = EventTarget.prototype[methodName];
			const layersBefore = countLayers();
			for (let i = 0; i < 50; i++) {
				const original = EventTarget.prototype[methodName];
				EventTarget.prototype[methodName] = function (this: EventTarget, ...args: Parameters<typeof original>) {
					return original.apply(this, args);
				};
				EventTarget.prototype[methodName] = original;
			}
			return {
				methodName,
				name: firstMethod.name,
				restored: EventTarget.prototype[methodName] === firstMethod,
				addedLayers: countLayers() - layersBefore,
				isPatched: layersBefore > 0,
			};
		}),
	);

	expect(result).toEqual([
		{ methodName: 'addEventListener', name: 'addEventListener', restored: true, addedLayers: 0, isPatched: true },
		{ methodName: 'removeEventListener', name: 'removeEventListener', restored: true, addedLayers: 0, isPatched: true },
	]);
});

test('the host page can add and remove proxy listeners whose prototype chain cannot be read', async ({ page }) => {
	await page.goto('/zone-js-host/#fragment-first');
	await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);

	const calls = await page.evaluate(() => {
		const button = document.getElementById('host-button')!;
		const calls: string[] = [];

		const revocable = Proxy.revocable(() => {}, {});
		revocable.revoke();
		button.addEventListener('click', revocable.proxy);
		button.removeEventListener('click', revocable.proxy);

		const endless: () => void = new Proxy(() => void calls.push('endless'), { getPrototypeOf: () => endless });
		button.addEventListener('click', endless);
		button.click();
		button.removeEventListener('click', endless);
		button.click();
		return calls;
	});

	expect(calls).toEqual(['endless']);
});

test("an unbound addEventListener() call adds a fragment's listener to the host page's window", async ({ page }) => {
	await page.goto('/zone-js-host/#fragment-first');
	await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);

	const zoneLog = await page.evaluate(() => {
		const fragmentWindow = window.frames['wf:test.zone-js-host' as never] as Window;
		const { addEventListener } = EventTarget.prototype;
		fragmentWindow.listenVia((listener) => addEventListener('unbound', listener), 'unbound');

		fragmentWindow.dispatchEvent(new Event('unbound'));
		const afterFragmentEvent = [...fragmentWindow.zoneLog];
		window.dispatchEvent(new Event('unbound'));
		return { afterFragmentEvent, afterHostEvent: fragmentWindow.zoneLog };
	});

	expect(zoneLog).toEqual({ afterFragmentEvent: [], afterHostEvent: ['unbound: app'] });
});

test("two fragments' listeners each run in their own fragment's zone", async ({ page }) => {
	await page.goto('/zone-js-host/');
	await page.evaluate(() => {
		const secondFragment = document.createElement('web-fragment');
		secondFragment.setAttribute('fragment-id', 'test.zone-js-host-injected-client');
		secondFragment.setAttribute('src', '/zone-js-host-injected-client/');
		document.body.append(secondFragment);
	});

	const fragmentIds = ['test.zone-js-host', 'test.zone-js-host-injected-client'];
	for (const id of fragmentIds) {
		const fragment = page.locator(`web-fragment[fragment-id="${id}"]`);
		await expect(fragment.getByRole('heading')).toBeVisible();
		const fragmentContext = await getFragmentContext(fragment);
		await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);
	}

	await step('on their own elements', async () => {
		for (const id of fragmentIds)
			await page.locator(`web-fragment[fragment-id="${id}"]`).locator('#early-button').click();
	});

	await step('on the same element', async () => {
		await page.evaluate((fragmentIds) => {
			const button = document.getElementById('host-button')!;
			for (const id of fragmentIds) {
				const fragmentWindow = window.frames[`wf:${id}` as never] as Window;
				fragmentWindow.listenVia((listener) => button.addEventListener('click', listener), 'host button');
			}
		}, fragmentIds);
		await page.locator('#host-button').click();
	});

	const zoneLogs = await page.evaluate(
		(fragmentIds) => fragmentIds.map((id) => (window.frames[`wf:${id}` as never] as Window).zoneLog),
		fragmentIds,
	);
	expect(zoneLogs).toEqual([
		['early-button: app', 'host button: app'],
		['early-button: app', 'host button: app'],
	]);
});
