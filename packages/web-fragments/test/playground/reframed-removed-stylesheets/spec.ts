import { test, expect, ElementHandle, Locator } from '@playwright/test';
const { beforeEach, step } = test;
import { addStreamedFragment, failOnBrowserErrors, getFragmentContext, holdRequests } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

const SCENARIO = '/reframed-removed-stylesheets/';
const CSS = { contentType: 'text/css', body: '' };

for (const { removed, remove } of [
	{ removed: 'a stylesheet', remove: () => document.querySelector('#theme')!.remove() },
	{ removed: 'an element with a stylesheet', remove: () => document.querySelector('#wrapper')!.remove() },
]) {
	test(`streaming: a fragment keeps loading after ${removed} is removed while it's loading`, async ({ page }) => {
		await holdRequests(page, '**/slow.css', CSS);
		const { fragment, response } = await addStreamedFragment(page, SCENARIO);

		await response.write(`
			<script>window.addEventListener('load', () => (window.loaded = true));</script>
			<div id="wrapper"><link id="theme" rel="stylesheet" href="/slow.css" /></div>
			<p id="after">after the stylesheet</p>`);
		await response.close();

		await expect(fragment.locator('#theme')).toBeAttached();
		await expect(fragment.locator('#after')).toHaveCount(0);

		// the stylesheet never loads, because its request is never released
		const fragmentContext = await getFragmentContext(fragment);
		await fragmentContext.evaluate(remove);
		await expect(fragment.locator('#after')).toBeVisible();
		await expect.poll(() => fragmentContext.evaluate(() => window.loaded)).toBe(true);
	});
}

test('streaming: a fragment keeps loading after a stylesheet in an element that was already removed', async ({
	page,
}) => {
	await holdRequests(page, '**/slow.css', CSS);
	const { fragment, response } = await addStreamedFragment(page, SCENARIO);

	await response.write(`
		<div id="wrapper">
			<script>document.querySelector('#wrapper').remove();</script>
			<link rel="stylesheet" href="/slow.css" />
		</div>
		<p id="after">after the stylesheet</p>`);
	await response.close();

	await expect(fragment.locator('#after')).toBeVisible();
	await expect(fragment.locator('#wrapper')).toHaveCount(0);
});

for (const attributes of [
	'disabled href="/slow.css"',
	'',
	'href=""',
	'href="http://:invalid"',
	'href="/slow.css" type="text/plain"',
	'href="/slow.css" type=""',
]) {
	test(`streaming: a fragment does not wait for a stylesheet that browsers don't load: <link rel="stylesheet" ${attributes}>`, async ({
		page,
	}) => {
		await holdRequests(page, '**/slow.css', CSS);
		const { fragment, response } = await addStreamedFragment(page, SCENARIO);

		await response.write(`
			<link id="theme" rel="stylesheet" ${attributes} />
			<p id="after">after the stylesheet</p>`);
		await response.close();

		await expect(fragment.locator('#after')).toBeVisible();
		await expect(fragment.locator('#theme')).toBeAttached();
	});
}

for (const { change, apply } of [
	{ change: 'disabled', apply: (theme: HTMLLinkElement) => void (theme.disabled = true) },
	{ change: 'left without a href', apply: (theme: HTMLLinkElement) => theme.removeAttribute('href') },
	{ change: 'given another type', apply: (theme: HTMLLinkElement) => void (theme.type = 'text/plain') },
	{ change: 'given another rel', apply: (theme: HTMLLinkElement) => void (theme.rel = 'help') },
]) {
	test(`streaming: a fragment keeps loading after a stylesheet is ${change} while it's loading`, async ({ page }) => {
		await holdRequests(page, '**/slow.css', CSS);
		const { fragment, response } = await addStreamedFragment(page, SCENARIO);

		await response.write(`
			<link id="theme" rel="stylesheet" href="/slow.css" />
			<p id="after">after the stylesheet</p>`);
		await response.close();
		await expect(fragment.locator('#theme')).toBeAttached();
		await expect(fragment.locator('#after')).toHaveCount(0);

		await fragment.locator('#theme').evaluate(apply);
		await expect(fragment.locator('#after')).toBeVisible();
	});
}

test('streaming: a fragment keeps loading after a custom element replaces the onload of a stylesheet and removes it', async ({
	page,
}) => {
	await holdRequests(page, '**/slow.css', CSS);
	const { fragment, response } = await addStreamedFragment(page, SCENARIO);
	await page.evaluate(() => {
		// connectedCallback() runs synchronously, while the html with the stylesheet is being inserted
		class ThemeSwitcher extends HTMLElement {
			connectedCallback() {
				const theme = this.querySelector('link')!;
				window.replacedTheme = { theme, loads: 0 };
				theme.onload = () => window.replacedTheme.loads++;
				theme.remove();
			}
		}
		customElements.define('theme-switcher', ThemeSwitcher);
	});

	await response.write(`
		<theme-switcher><link rel="stylesheet" href="/slow.css" /></theme-switcher>
		<p id="after">after the stylesheet</p>`);
	await response.close();

	await expect(fragment.locator('#after')).toBeVisible();
	const { loads, hasParent } = await page.evaluate(() => ({
		loads: window.replacedTheme.loads,
		hasParent: window.replacedTheme.theme.parentNode !== null,
	}));
	expect(loads).toBe(0);
	expect(hasParent).toBe(false);
});

test('streaming: a fragment keeps loading after a stylesheet whose onload is replaced has loaded', async ({ page }) => {
	const stylesheet = await holdRequests(page, '**/slow.css', CSS);
	const { fragment, response } = await addStreamedFragment(page, SCENARIO);

	await response.write(`
		<link id="theme" rel="stylesheet" href="/slow.css" />
		<p id="after">after the stylesheet</p>`);
	await response.close();
	await expect(fragment.locator('#theme')).toBeAttached();

	const fragmentContext = await getFragmentContext(fragment);
	await fragmentContext.evaluate(() => {
		document.querySelector<HTMLLinkElement>('#theme')!.onload = () => (window.loaded = true);
	});
	stylesheet.release();
	await expect(fragment.locator('#after')).toBeVisible();
	expect(await fragmentContext.evaluate(() => window.loaded)).toBe(true);
});

test('streaming: a fragment still waits for a stylesheet that is moved while it is loading', async ({ page }) => {
	const stylesheet = await holdRequests(page, '**/slow.css', CSS);
	const { fragment, response } = await addStreamedFragment(page, SCENARIO);

	await response.write(`
		<div id="new-parent"></div>
		<link id="theme" rel="stylesheet" href="/slow.css" />
		<p id="after">after the stylesheet</p>`);
	await response.close();
	await expect(fragment.locator('#theme')).toBeAttached();

	const fragmentContext = await getFragmentContext(fragment);
	await fragmentContext.evaluate(async () => {
		document.querySelector('#new-parent')!.append(document.querySelector('#theme')!);
		await new Promise((resolve) => setTimeout(resolve));
	});
	await expect(fragment.locator('#new-parent #theme')).toBeAttached();
	await expect(fragment.locator('#after')).toHaveCount(0);

	stylesheet.release();
	await expect(fragment.locator('#after')).toBeVisible();
});

for (const { settled, settle } of [
	{ settled: 'removed', settle: (theme: Locator) => theme.evaluate((theme) => theme.remove()) },
	{ settled: 'loaded', settle: () => {} },
]) {
	test(`streaming: a ${settled} stylesheet that is inserted again does not end the wait for the next one`, async ({
		page,
	}) => {
		const stylesheet = await holdRequests(page, '**/slow.css', CSS);
		const nextStylesheet = await holdRequests(page, '**/next.css', CSS);
		const { fragment, response } = await addStreamedFragment(page, SCENARIO);

		await response.write(`
			<link id="theme" rel="stylesheet" href="/slow.css" />
			<link id="next" rel="stylesheet" href="/next.css" />
			<p id="after">after the stylesheets</p>`);
		await response.close();
		await expect(fragment.locator('#theme')).toBeAttached();

		const theme = await fragment.locator('#theme').elementHandle();
		await settle(fragment.locator('#theme'));
		stylesheet.release();
		await expect(fragment.locator('#next')).toBeAttached();

		await insertAgain(fragment, theme!);
		await expect(fragment.locator('#after')).toHaveCount(0);

		nextStylesheet.release();
		await expect(fragment.locator('#after')).toBeVisible();
	});
}

test('streaming: a fragment whose response fails does not continue after the stylesheet it was waiting for', async ({
	page,
}) => {
	const stylesheet = await holdRequests(page, '**/slow.css', CSS);
	const { fragment, response } = await addStreamedFragment(page, SCENARIO);

	await response.write(`
		<p id="before">before the stylesheet</p>
		<link id="theme" rel="stylesheet" href="/slow.css" />
		<p id="after">after the stylesheet</p>`);
	await expect(fragment.locator('#theme')).toBeAttached();
	const theme = await fragment.locator('#theme').elementHandle();

	await response.fail();
	// what has arrived stays, like in a page
	await expect(fragment.locator('#theme')).toBeAttached();
	await expect(fragment.locator('#before')).toBeVisible();
	await expect(fragment.locator('#after')).toHaveCount(0);

	await step('the stylesheet is inserted again, and loads', async () => {
		stylesheet.release();
		await insertAgain(fragment, theme!);
		await expect(fragment.locator('#after')).toHaveCount(0);
	});
});

/**
 * Inserts a stylesheet at the end of the fragment, and waits until it has loaded there.
 */
async function insertAgain(fragment: Locator, stylesheet: ElementHandle<Node>) {
	await fragment.locator('wf-document').evaluate(async (fragmentDocument, stylesheet) => {
		const loaded = new Promise((resolve) => stylesheet.addEventListener('load', () => setTimeout(resolve)));
		fragmentDocument.append(stylesheet);
		await loaded;
	}, stylesheet);
}

declare global {
	interface Window {
		loaded?: boolean;
		replacedTheme: { theme: HTMLLinkElement; loads: number };
	}
}
