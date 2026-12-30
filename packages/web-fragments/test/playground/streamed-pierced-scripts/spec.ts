import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		runs: string[];
		isInitialized?: boolean;
	}
}

const FRAGMENT_ID = 'streamed-pierced-scripts';

/** A script that reports that it ran, and in which realm. */
const report = (name: string) => `parent.runs.push('${name}' + (window === parent ? ' in the host realm' : ''));`;

/** The start of the html. It's long, because browsers wait for about 1 KB before they show the first html of a page. */
const START = `<!doctype html><html><head><title>streamed</title></head><body><!--${'-'.repeat(2000)}--><h2>start</h2>`;

/** Opens an app shell with a fragment whose html arrives in parts, as the test sends them. */
async function openStreamedFragment(page: Page, appShell = '') {
	const id = randomUUID();
	const post = async (action: string, data = '') => {
		const response = await page.request.post(`/${FRAGMENT_ID}/${action}?test=${id}`, { data });
		expect(response.ok()).toBe(true);
	};
	// Web Fragments must start once the fragment has started to arrive, and before all of it is there.
	const started = Promise.withResolvers<void>();
	await page.route('**/assets/*.js', async (route) => {
		await started.promise;
		await route.continue();
	});
	await page.goto(`/${FRAGMENT_ID}/${appShell}?test=${id}`, { waitUntil: 'commit' });
	const runs = () => page.evaluate(() => window.runs);
	const fragment = {
		element: page.locator('web-fragment'),
		send: (html: string) => post('send', html),
		end: (html = '') => post('send', html).then(() => post('end')),
		runs,
		expectRuns: (expected: string[]) => expect.poll(runs).toEqual(expected),
	};
	await fragment.send(START);
	const isPierced = process.env.PIERCING !== 'false';
	await page.getByRole('heading', { name: isPierced ? 'start' : 'WF Playground' }).waitFor({ state: 'attached' });
	started.resolve();
	// WebKit doesn't run async scripts before the page is parsed, but it runs a module that a script imports.
	await page.evaluate(() => import(document.querySelector<HTMLScriptElement>('script[type=module][async]')!.src));
	await expect.poll(() => page.evaluate(() => window.isInitialized)).toBe(true);
	return fragment;
}

/** Long enough for a script that is there to run, if nothing holds it back. */
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));

test('scripts run as they arrive, and the document is complete once the html is', async ({ page }) => {
	const fragment = await openStreamedFragment(page);

	await step('scripts that the parser waits for run right away, in order', async () => {
		await fragment.send(
			`<script>
				${report('first')}
				document.addEventListener('DOMContentLoaded', () => { ${report('DOMContentLoaded')} });
				window.addEventListener('load', () => { ${report('load')} });
			</script>`,
		);
		await fragment.expectRuns(['first']);
		await fragment.send(`<p>second part</p><script>${report('second')}</script><script>${report('third')}</script>`);
		await fragment.expectRuns(['first', 'second', 'third']);
	});

	await step('the fragment is in its <web-fragment> already, and goes on arriving there', async () => {
		await expect(fragment.element.getByText('second part')).toBeVisible();
		await fragment.send(`<p>third part</p>`);
		await expect(fragment.element.getByText('third part')).toBeVisible();
	});

	await step('deferred scripts and modules wait for the rest of the html, and async ones do not', async () => {
		await fragment.send(
			`<script type="module">${report('module')}</script>
			<script defer src="data:text/javascript,${encodeURIComponent(report('deferred'))}"></script>
			<script type="module" async>${report('async module')}</script>
			<script>${report('readyState')} parent.runs.push(document.readyState);</script>`,
		);
		await expect
			.poll(async () => (await fragment.runs()).slice(3).sort())
			.toEqual(['async module', 'loading', 'readyState']);
	});

	await step('then the document is complete', async () => {
		await fragment.end(`<script>${report('last')}</script></body></html>`);
		await expect
			.poll(async () => (await fragment.runs()).slice(6))
			.toEqual(['last', 'module', 'deferred', 'DOMContentLoaded', 'load']);
	});
});

test('a script that arrives in parts runs once its end tag is there', async ({ page }) => {
	const fragment = await openStreamedFragment(page);
	await fragment.send(`<script>${report('first')}</script>`);
	await fragment.expectRuns(['first']);

	let expected = ['first'];
	for (const [name, attributes] of [
		['classic', ''],
		['async module', 'type="module" async'],
	]) {
		await step(name, async () => {
			await fragment.send(`<script ${attributes}>${report(`${name}, first half`)}`);
			await settle(page);
			await fragment.expectRuns(expected);
			await fragment.send(report(`${name}, second half`));
			await settle(page);
			await fragment.expectRuns(expected);
			await fragment.send('</script>');
			expected = [...expected, `${name}, first half`, `${name}, second half`];
			await fragment.expectRuns(expected);
		});
	}
	await fragment.end();
	await settle(page);
	// nothing runs again
	expect(await fragment.runs()).toEqual(expected);
});

test('event handlers, templates and data blocks that arrive late work', async ({ page }) => {
	const fragment = await openStreamedFragment(page);
	await fragment.send(`<script>${report('first')}</script>`);
	await fragment.expectRuns(['first']);

	await fragment.send(`<button onclick="${report('click')}">late button</button>`);
	// WebKit renders no frames before the page is parsed, and click() waits for them
	await fragment.element.getByRole('button', { name: 'late button' }).dispatchEvent('click');
	await fragment.expectRuns(['first', 'click']);

	await fragment.send(
		`<script type="application/json" id="data">{"value":"data"}</script>
		<template id="template"><script>${report('template')}</script></template>
		<script>
			parent.runs.push(document.querySelector('#data').type, JSON.parse(document.querySelector('#data').textContent).value);
			document.body.append(document.querySelector('#template').content.cloneNode(true));
		</script>`,
	);
	await fragment.expectRuns(['first', 'click', 'application/json', 'data', 'template']);
	await fragment.end();
	await settle(page);
	// nothing runs again
	expect(await fragment.runs()).toEqual(['first', 'click', 'application/json', 'data', 'template']);
});

test('scripts that arrive after the fragment was removed never run', async ({ page }) => {
	const fragment = await openStreamedFragment(page);
	await fragment.send(`<script>${report('first')}</script><script>${report('unfinished')}`);
	await fragment.expectRuns(['first']);
	await fragment.element.evaluate((element) => element.remove());
	await fragment.end(`</script><script>${report('late')}</script>`);
	await settle(page);
	expect(await fragment.runs()).toEqual(['first']);
});

test('a fragment that is moved into a <web-fragment> while it arrives goes on running its scripts', async ({
	page,
}) => {
	const fragment = await openStreamedFragment(page, 'end-of-body.html');
	await page.evaluate((id) => {
		const element = document.createElement('web-fragment');
		element.setAttribute('fragment-id', id);
		document.body.prepend(element);
	}, FRAGMENT_ID);
	await fragment.send(`<script>${report('first')}</script>`);
	await expect(fragment.element.getByRole('heading', { name: 'start' })).toBeVisible();
	await fragment.send(`<p>second part</p><script>${report('second')}</script>`);
	await expect(fragment.element.getByText('second part')).toBeVisible();
	await fragment.expectRuns(['first', 'second']);
	await fragment.end(`<script type="module">${report('module')}</script>`);
	await fragment.expectRuns(['first', 'second', 'module']);
});

test("a fragment is complete once its html is, even if the app shell's isn't", async ({ page }) => {
	const heldBack = Promise.withResolvers<void>();
	await page.route(`**/${FRAGMENT_ID}/held-back.js`, async (route) => {
		await heldBack.promise;
		await route.fulfill({ contentType: 'text/javascript', body: '' });
	});
	const fragment = await openStreamedFragment(page, 'slow-app-shell.html');
	await fragment.end(
		`<script>window.addEventListener('load', () => { ${report('load')} });</script>
		<script type="module">${report('module')}</script></body></html>`,
	);
	await fragment.expectRuns(['module', 'load']);
	expect(await page.evaluate(() => document.readyState)).toBe('loading');
	heldBack.resolve();
	await expect(page.getByText('app shell footer')).toBeVisible();
	await expect(page.locator('wf-end')).toHaveCount(0);
});
