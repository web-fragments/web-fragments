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

test('the host page can replace addEventListener() and removeEventListener() after a fragment is created', async ({
	page,
}) => {
	await page.goto('/zone-js-host/#fragment-first');
	await expect.poll(() => page.evaluate(() => Array.isArray(window.hostZoneLog))).toBe(true);

	const result = await page.evaluate(() => {
		const calls: string[] = [];
		const wrap = (target: EventTarget, label: string) => {
			const original = target.addEventListener;
			target.addEventListener = function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
				calls.push(`${label} wrapper`);
				return original.apply(this, args);
			};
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

	expect(result).toEqual({
		prototypeWrapped: ['second wrapper', 'first wrapper', 'listener'],
		instanceWrapped: ['own wrapper', 'second wrapper', 'first wrapper', 'listener'],
		otherElement: ['second wrapper', 'first wrapper', 'listener'],
		own: expect.arrayContaining(['addEventListener']),
	});
});
