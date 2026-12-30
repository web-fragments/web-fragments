import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import type { Browser } from '@playwright/test';
import {
	describeUntouchedPage,
	findLeaks,
	summarizeLeaks,
	watchHostPageScript,
	watchHostScripts,
} from './host-page.ts';

const { chromium }: typeof import('@playwright/test') = createRequire(import.meta.url)('@playwright/test');
const origin = 'http://localhost';
let browser: Browser;
let untouchedPage: string;
before(async () => {
	browser = await chromium.launch();
	const page = await newPage();
	await page.goto(`${origin}/frame`);
	untouchedPage = await describeUntouchedPage(page);
	await page.context().close();
});
after(() => browser.close());

async function newPage() {
	const context = await browser.newContext();
	await context.addInitScript(watchHostPageScript);
	await context.route(`${origin}/**`, (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith('.js')) return route.fulfill({ contentType: 'text/javascript', body: 'export {}' });
		if (pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: '<title>fragment</title>' });
		return route.fulfill({
			contentType: 'text/html',
			body: '<body><web-fragment></web-fragment><iframe name="wf:wpt" src="/frame"></iframe></body>',
		});
	});
	return context.newPage();
}

/** Loads an app shell, runs something in an iframe that stands in for the fragment, and returns the leaks. */
async function leaksOf(leak: (hostWindow: Window & typeof globalThis) => void) {
	const page = await newPage();
	const findHostScripts = await watchHostScripts(page, origin);
	await page.goto(`${origin}/test.html`);
	await page.frame({ name: 'wf:wpt' })!.evaluate(`(${leak.toString()})(window.top)`);
	await page.waitForTimeout(100);
	const leaks = [...(await findLeaks(page, untouchedPage)), ...findHostScripts('/test.html')];
	await page.context().close();
	return leaks;
}

test('reports nothing when the fragment keeps to itself', async () => {
	assert.deepEqual(
		await leaksOf(() => {
			Object.assign(window, { example: 1 });
			customElements.define('x-example', class extends HTMLElement {});
			document.body.append('text');
		}),
		[],
	);
});

test('reports globals and changes of built-in objects', async () => {
	const leaks = await leaksOf((host) => {
		Object.assign(host, { example: 1 });
		Object.assign(host.Array.prototype, { example: 1 });
		host.JSON.parse = () => {};
		delete (host as { fetch?: unknown }).fetch;
	});
	assert.deepEqual(leaks, [
		'added: Array.prototype.example',
		'changed: JSON.parse',
		'global: example',
		'removed: fetch',
	]);
});

test('reports custom elements', async () => {
	const leaks = await leaksOf((host) => host.customElements.define('x-example', class extends host.HTMLElement {}));
	assert.deepEqual(leaks, ['custom element: x-example']);
});

test('reports changes of the document outside of the fragment', async () => {
	const leaks = await leaksOf((host) => {
		host.document.head.append(host.document.createElement('style'));
		host.document.body.className = 'example';
		host.document.querySelector('web-fragment')!.append('text');
		host.document.adoptedStyleSheets.push(new host.CSSStyleSheet());
	});
	assert.deepEqual(leaks, [
		'<style> added to <head> in the app shell',
		'attribute class of <body> changed in the app shell',
		'stylesheet adopted by the document',
		'text "text" added to <web-fragment> inside <web-fragment>',
	]);
});

test('reports scripts and modules that run in the app shell', async () => {
	const leaks = await leaksOf((host) => {
		const button = host.document.createElement('button');
		button.setAttribute('onclick', "import('/module.js')");
		button.click();
	});
	assert.deepEqual(leaks, ['inline script or event handler', 'module: /module.js']);
});

test('keeps the list readable', () => {
	assert.deepEqual(summarizeLeaks(['b', 'a', 'b']), ['a', 'b']);
	const many = summarizeLeaks(Array.from({ length: 25 }, (_, i) => `global: ${i}`));
	assert.equal(many.length, 21);
	assert.equal(many.at(-1), '5 more');
});
