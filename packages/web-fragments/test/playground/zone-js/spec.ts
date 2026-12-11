import { test, expect, Frame } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		zoneLog: string[];
	}
}

const getZoneLog = (fragmentContext: Frame) => fragmentContext.evaluate(() => window.zoneLog);
const clearZoneLog = (fragmentContext: Frame) => fragmentContext.evaluate(() => (window.zoneLog.length = 0));

// Angular runs change detection when a task, such as an event listener, completes in its zone (NgZone).
// The fragment loads zone.js into its iframe realm, so its listeners must run in its zones, wherever reframed registers them.
test('fragment event listeners run in the zone that registered them (zone.js)', async ({ page }) => {
	await page.goto('/zone-js/');

	const fragment = page.locator('web-fragment[fragment-id="zone-js"]');
	await expect(fragment.getByRole('heading')).toHaveText('zone.js fragment');
	const fragmentContext = await getFragmentContext(fragment);
	await expect.poll(() => fragmentContext.evaluate(() => Array.isArray(window.zoneLog))).toBe(true);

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

	await step('listeners on the window and document', async () => {
		await clearZoneLog(fragmentContext);
		// a keydown on the main <body> is retargeted to the fragment's window and document
		await page.keyboard.press('x');
		expect(await getZoneLog(fragmentContext)).toEqual(['document keydown: app', 'window keydown: app']);
	});

	await step('removeEventListener removes listeners that zone.js registered', async () => {
		await fragmentContext.evaluate(() => (window as unknown as { removeListeners(): void }).removeListeners());
		await clearZoneLog(fragmentContext);

		await fragment.locator('#created-button').click();
		await fragment.locator('#parsed-button').click();
		await page.keyboard.press('x');
		expect(await getZoneLog(fragmentContext)).toEqual([]);
	});
});
