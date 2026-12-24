import { test, expect, Frame } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		zoneLog: string[];
		zoneErrors: string[];
		mediaQueryList: MediaQueryList;
		scriptZone: string;
		scriptLoadZone: string;
		observeInZone(target: Element): Promise<string[]>;
	}
}

// buttons that get their listener before they're attached to the fragment
const listenBeforeAttachButtons = [
	'cloned-button',
	'detached-inner-html-button',
	'template-clone-button',
	'imported-button',
	'range-button',
	'dom-parser-button',
	'reattached-button',
];

const getZoneLog = (fragmentContext: Frame) => fragmentContext.evaluate(() => window.zoneLog);
const clearZoneLog = (fragmentContext: Frame) => fragmentContext.evaluate(() => (window.zoneLog.length = 0));

// Angular runs change detection when a task, such as an event listener, completes in its zone (NgZone).
// The fragment loads zone.js into its iframe realm, so its listeners must run in its zones, wherever reframed registers them.
test('fragment event listeners run in the zone that registered them (zone.js)', async ({ page }) => {
	await page.goto('/zone-js/');

	const fragment = page.locator('web-fragment[fragment-id="test.zone-js"]');
	await expect(fragment.getByRole('heading')).toHaveText('zone.js fragment');
	const fragmentContext = await getFragmentContext(fragment);
	await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);

	await step('the onload property of a script', async () => {
		await expect.poll(() => fragmentContext.evaluate(() => window.scriptLoadZone)).toBe('app');
		expect(await fragmentContext.evaluate(() => window.scriptZone)).toBe('<root>');
	});

	await step('listeners on elements created with createElement() and createElementNS()', async () => {
		await clearZoneLog(fragmentContext);
		await fragment.locator('#created-button').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['created button: app', 'document: app', 'window: app']);

		await clearZoneLog(fragmentContext);
		await fragment.locator('#created-svg').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['created svg: app', 'document: app', 'window: app']);
	});

	await step('listeners on custom elements', async () => {
		await clearZoneLog(fragmentContext);
		await fragment.locator('#custom-element').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['custom element: app', 'document: app', 'window: app']);
	});

	await step('listeners on elements created by the HTML parser', async () => {
		await clearZoneLog(fragmentContext);
		await fragment.locator('#parsed-button').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['parsed button: app', 'document: app', 'window: app']);

		await clearZoneLog(fragmentContext);
		await fragment.locator('#inner-html-button').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['innerHTML button: app', 'document: app', 'window: app']);
	});

	await step('listeners on parsed elements in a nested shadow root', async () => {
		await clearZoneLog(fragmentContext);
		await fragment.locator('#nested-shadow-button').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['nested shadow button: app', 'document: app', 'window: app']);
	});

	for (const id of listenBeforeAttachButtons) {
		await step(`listeners added before the element is attached: ${id}`, async () => {
			await clearZoneLog(fragmentContext);
			await fragment.locator(`#${id}`).click();
			expect(await getZoneLog(fragmentContext)).toEqual([`${id}: app`, 'document: app', 'window: app']);
		});
	}

	await step('listener objects', async () => {
		await clearZoneLog(fragmentContext);
		await fragment.locator('#listener-object-button').click();
		expect(await getZoneLog(fragmentContext)).toEqual(['listener object: app', 'document: app', 'window: app']);
	});

	await step('listeners on a MediaQueryList', async () => {
		await clearZoneLog(fragmentContext);
		await fragmentContext.evaluate(() => window.mediaQueryList.dispatchEvent(new Event('change')));
		expect(await getZoneLog(fragmentContext)).toEqual(['media query: app']);
	});

	await step('the callbacks of observers', async () => {
		const log = await fragmentContext.evaluate(() => window.observeInZone(document.getElementById('parsed-button')!));
		expect(log).toEqual(['mutation observer: app 1', 'intersection observer: app true']);
	});

	await step('listeners on the window and document', async () => {
		await clearZoneLog(fragmentContext);
		// a keydown on the main <body> is retargeted to the fragment's window and document
		await page.keyboard.press('x');
		expect(await getZoneLog(fragmentContext)).toEqual(['document keydown: app', 'window keydown: app']);
	});

	await step('a zone handles what the listeners on the window and document throw', async () => {
		// the keyup of the key that the step before pressed on the main <body>
		expect(await fragmentContext.evaluate(() => window.zoneErrors)).toEqual([
			'document keyup: errors',
			'window keyup: errors',
			'window keyup with once: errors',
			'window.onkeyup: errors',
		]);
	});

	await step('removeEventListener removes listeners that zone.js registered', async () => {
		await fragmentContext.evaluate(() => (window as unknown as { removeListeners(): void }).removeListeners());
		await clearZoneLog(fragmentContext);

		await fragment.locator('#created-button').click();
		await fragment.locator('#parsed-button').click();
		await fragment.locator('#nested-shadow-button').click();
		for (const id of listenBeforeAttachButtons) await fragment.locator(`#${id}`).click();
		await fragment.locator('#listener-object-button').click();
		await fragmentContext.evaluate(() => window.mediaQueryList.dispatchEvent(new Event('change')));
		await page.keyboard.press('x');
		expect(await getZoneLog(fragmentContext)).toEqual([]);
	});
});
