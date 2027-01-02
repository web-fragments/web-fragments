import { test, expect, Locator, Frame } from '@playwright/test';
const { beforeEach, step, describe } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragment: Locator;
let fragmentContext: Frame;

declare global {
	interface Window {
		eventLog: string[][];
	}
}

beforeEach(async ({ page }) => {
	await page.goto('/reframed-event-registration/');

	fragment = page.locator('web-fragment');
	fragmentContext = await getFragmentContext(fragment);

	// wait for the fragment to load
	await expect(fragment.locator('h2')).toHaveText('reframed-event-registration fragment');

	// reset the log as some browsers fire focus event on page load, but this is not consistent across browsers
	await page.evaluate(() => (window.eventLog.length = 0));
});

describe('reframed: event registration', () => {
	test('harness init', async ({ page }) => {
		await step('ensure the test harness app loaded', async () => {
			await expect(page).toHaveTitle('WF Playground: reframed-event-registration');
			await expect(page.locator('h1')).toHaveText('WF Playground: reframed-event-registration');
		});

		const eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);
	});

	test('main click handling (<h1>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on h1 in the main document should not trigger any events in the fragment
		await page.locator('h1').click();

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
		// type, phase, source, 				currentTarget, target, activeElement, isTrusted, composedPath
			['click', 1, 	'main window', 		'main window', 	'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 1, 	'main document', 	'main document','h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 1, 	'main html', 			'main html', 		'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 1, 	'main body', 			'main body', 		'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 3, 	'main body', 			'main body', 		'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 3, 	'main html', 			'main html', 		'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 3, 	'main document', 	'main document','h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
			['click', 3, 	'main window', 		'main window', 	'h1', 'main body',	true, 			'h1 > main body > main html > main document > main window'],
		]);
	});

	test('fragment click handling (<h2>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on h1 in the main document should not trigger any events in the fragment
		await fragment.locator('h2').click();

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
		// type, phase, source, 				currentTarget, target, activeElement, isTrusted, composedPath
			['click',	1,	'main window',		'main window',	'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main document',	'main document','web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main html',			'main html',		'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main body',			'main body',		'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'wf window',			'wf window',		'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	1,	'wf document',		'wf document',	'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	1,	'wf html',				'wf html',			'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	1,	'wf body',				'wf body',			'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	3,	'wf body',				'wf body',			'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	3,	'wf html',				'wf html',			'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	3,	'wf document',		'wf document',	'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	3,	'wf window',			'wf window',		'h2',						'wf body',			true,			'h2 > wf body > wf html > wf document > wf window'],
			['click',	3,	'main body',			'main body',		'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main html',			'main html',		'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main document',	'main document','web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main window',		'main window',	'web-fragment',	'main body',		true,			'h2 > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
		]);
	});

	test('main click handling (<html>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await page.locator('html').click({ position: { x: 0, y: 0 } });

		eventLog = await page.evaluate(() => window.eventLog);

		// prettier-ignore
		expect(eventLog).toEqual([
		// type, phase, source, 				currentTarget, 	target, 		activeElement, isTrusted, composedPath
			['click', 1,	'main window',	'main window',	'main html','main body',		true,			'main html > main document > main window'],
			['click', 1,	'wf window',		'wf window',		'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
			['click', 1,	'main document','main document','main html','main body',		true,			'main html > main document > main window'],
			['click', 1,	'wf document',	'wf document',	'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
			['click', 2,	'main html',		'main html',		'main html','main body',		true,			'main html > main document > main window'],
			['click', 2,	'wf html',			'wf html',			'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
			['click', 2,	'main html',		'main html',		'main html','main body',		true,			'main html > main document > main window'],
			['click', 2,	'wf html',			'wf html',			'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
			['click', 3,	'main document','main document','main html','main body',		true,			'main html > main document > main window'],
			['click', 3,	'wf document',	'wf document',	'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
			['click', 3,	'main window',	'main window',	'main html','main body',		true,			'main html > main document > main window'],
			['click', 3,	'wf window',		'wf window',		'wf html',	'wf body',			true,			'wf html > wf document > wf window'],
		]);
	});

	test('fragment click handling (<html>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await fragment.locator('wf-html').click();

		eventLog = await page.evaluate(() => window.eventLog);

		// prettier-ignore
		expect(eventLog).toEqual([
		// type, 		phase, source, 				currentTarget, 		target, 			activeElement, 	isTrusted, composedPath
			['click',	1,	'main window',		'main window',		'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main document',	'main document',	'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main html',			'main html',			'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'main body',			'main body',			'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	1,	'wf window',			'wf window',			'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	1,	'wf document',		'wf document',		'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	1,	'wf html',				'wf html',				'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	2,	'wf body',				'wf body',				'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	2,	'wf body',				'wf body',				'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	3,	'wf html',				'wf html',				'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	3,	'wf document',		'wf document',		'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	3,	'wf window',			'wf window',			'wf body',			'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['click',	3,	'main body',			'main body',			'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main html',			'main html',			'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main document',	'main document',	'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',	3,	'main window',		'main window',		'web-fragment',	'main body',		true,			'body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
		]);
	});

	test('main click handling ("click me" button)', async ({ page, browserName }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await page.locator('#clickButton').click();

		eventLog = await page.evaluate(() => window.eventLog);

		// for some weird reason *local* webkit running under playwright doesn't fire focus events
		// eslint-disable-next-line playwright/no-conditional-in-test
		if (!process.env.CI && browserName === 'webkit') {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, phase, source, 				currentTarget, 		target, 	activeElement, isTrusted, composedPath
				['click', 1,	'main window',		'main window',	'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 1,	'main document',	'main document','button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 1,	'main html',			'main html',		'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 1,	'main body',			'main body',		'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 2,	'button',					'button',				'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 2,	'button',					'button',				'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 3,	'main body',			'main body',		'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 3,	'main html',			'main html',		'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 3,	'main document',	'main document','button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
				['click', 3,	'main window',		'main window',	'button',	'main body',	true,	'button > section > main body > main html > main document > main window'],
			]);
		} else {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, phase, source, 				currentTarget, 		target, 	activeElement, isTrusted, composedPath
				['focus',		1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',		1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',		1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',		1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	3,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	3,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	3,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',	3,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		2,	'button',					'button',				'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		2,	'button',					'button',				'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
			]);
		}
	});

	test('fragment click handling ("click me" button)', async ({ page, browserName }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await fragment.locator('#wfClickButton').click();

		eventLog = await page.evaluate(() => window.eventLog);

		// for some weird reason local webkit running under playwright doesn't fire focus events
		// eslint-disable-next-line playwright/no-conditional-in-test
		if (!process.env.CI && browserName === 'webkit') {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
			// type, 		phase, source, 				currentTarget, 		target, 			activeElement, 	isTrusted, composedPath
				['click',	1,	'main window',		'main window',		'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	1,	'main document',	'main document',	'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	1,	'main html',			'main html',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	1,	'main body',			'main body',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	1,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	1,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	1,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	1,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	2,	'button',					'button',					'button',				'wf body',			true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['click',	2,	'button',					'button',					'button',				'wf body',			true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['click',	3,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	3,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	3,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	3,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',	3,	'main body',			'main body',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	3,	'main html',			'main html',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	3,	'main document',	'main document',	'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',	3,	'main window',		'main window',		'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			]);
		} else {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
			// type, 	phase, 	source, 				currentTarget, 			target, 				activeElement, 		isTrusted, composedPath
				['focus',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		2,	'button',					'button',					'button',				'button',				true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['click',		2,	'button',					'button',					'button',				'button',				true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['click',		3,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
			]);
		}
	});

	test('main click handling ("focus input" button)', async ({ page, browserName }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await page.locator('#focusButton').click();

		eventLog = await page.evaluate(() => window.eventLog);

		// for some weird reason local webkit running under playwright doesn't fire focus events
		// eslint-disable-next-line playwright/no-conditional-in-test
		if (!process.env.CI && browserName === 'webkit') {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, phase, source, 				currentTarget, 		target, 	activeElement, isTrusted, composedPath
				['click',		1,	'main window',		'main window',	'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main document',	'main document','button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main html',			'main html',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['click',		1,	'main body',			'main body',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['click',		2,	'#focusButton',		'button',				'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focus',		1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',		1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',		1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',		1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	3,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	3,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	3,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',	3,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['click',		3,	'main body',			'main body',		'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main html',			'main html',		'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main document',	'main document','button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',		3,	'main window',		'main window',	'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
			]);
		} else {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, 	phase, 	source, 					currentTarget, 	target, 	activeElement, isTrusted, composedPath
				['focus',			1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',			1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',			1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focus',			1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		3,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		3,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		3,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['focusin',		3,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',			1,	'main window',		'main window',	'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',			1,	'main document',	'main document','button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',			1,	'main html',			'main html',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',			1,	'main body',			'main body',		'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['click',			2,	'#focusButton',		'button',				'button',	'button',				true,			'button > section > main body > main html > main document > main window'],
				['blur',			1,	'main window',		'main window',	'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['blur',			1,	'main document',	'main document','button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['blur',			1,	'main html',			'main html',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['blur',			1,	'main body',			'main body',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	1,	'main window',		'main window',	'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	1,	'main document',	'main document','button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	1,	'main html',			'main html',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	1,	'main body',			'main body',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	3,	'main body',			'main body',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	3,	'main html',			'main html',		'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	3,	'main document',	'main document','button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focusout',	3,	'main window',		'main window',	'button',	'main body',		true,			'button > section > main body > main html > main document > main window'],
				['focus',			1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',			1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',			1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focus',			1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		3,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		3,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		3,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['focusin',		3,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
				['click',			3,	'main body',			'main body',		'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',			3,	'main html',			'main html',		'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',			3,	'main document',	'main document','button',	'input',				true,			'button > section > main body > main html > main document > main window'],
				['click',			3,	'main window',		'main window',	'button',	'input',				true,			'button > section > main body > main html > main document > main window'],
		]);
		}
	});

	test('fragment click handling ("focus input" button)', async ({ page, browserName }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// clicking on the body element of the main document should!
		await fragment.locator('#wfFocusButton').click();

		eventLog = await page.evaluate(() => window.eventLog);

		// for some weird reason local webkit running under playwright doesn't fire focus events
		// eslint-disable-next-line playwright/no-conditional-in-test
		if (!process.env.CI && browserName === 'webkit') {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, 		phase, source, 				currentTarget, 		target, 				activeElement, 	isTrusted, composedPath
				['click',		1,	'main window',		'main window',		'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main document',	'main document',	'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main html',			'main html',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'main body',			'main body',			'web-fragment',	'main body',		true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		1,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		1,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		2,	'#wfFocusButton',	'button',					'button',				'wf body',			true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['focus',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',		1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',		1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',	3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',	3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'wf body',				'wf body',				'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf html',				'wf html',				'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf document',		'wf document',		'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'wf window',			'wf window',			'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',		3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',		3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			]);
		} else {
			// prettier-ignore
			// eslint-disable-next-line playwright/no-conditional-expect
			expect(eventLog).toEqual([
				// type, 		phase, 	source, 				currentTarget, 		target, 				activeElement, 	isTrusted, composedPath
				['focus',			1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',			1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',			1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',			1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focus',			1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['focusin',		3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			1,	'wf window',			'wf window',			'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			1,	'wf document',		'wf document',		'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			1,	'wf html',				'wf html',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			1,	'wf body',				'wf body',				'button',				'button',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			2,	'#wfFocusButton',	'button',					'button',				'button',				true,			'button > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
				['blur',			1,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['blur',			1,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['blur',			1,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['blur',			1,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	1,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	1,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	1,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	1,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	3,	'wf body',				'wf body',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	3,	'wf html',				'wf html',				'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	3,	'wf document',		'wf document',		'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focusout',	3,	'wf window',			'wf window',			'button',				'wf body',			true,			'button > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focus',			1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['focusin',		3,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
				['click',			3,	'wf body',				'wf body',				'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			3,	'wf html',				'wf html',				'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			3,	'wf document',		'wf document',		'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			3,	'wf window',			'wf window',			'button',				'input',				true,			'button > section > wf body > wf html > wf document > wf window'],
				['click',			3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
				['click',			3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'button > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
		]);
		}
	});

	test('main keydown handling (<body>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		await page.keyboard.press('x');

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
		// type, 		phase, source, 				currentTarget, 	target, 		activeElement, isTrusted, composedPath
			['keydown', 1,	'main window',	'main window',	'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 1,	'wf window',		'wf window',		'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 1,	'main document','main document','main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 1,	'wf document',	'wf document',	'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 1,	'main html',		'main html',		'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 1,	'wf html',			'wf html',			'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 2,	'main body',		'main body',		'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 2,	'wf body',			'wf body',			'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 2,	'main body',		'main body',		'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 2,	'wf body',			'wf body',			'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 3,	'main html',		'main html',		'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 3,	'wf html',			'wf html',			'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 3,	'main document','main document','main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 3,	'wf document',	'wf document',	'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
			['keydown', 3,	'main window',	'main window',	'main body','main body',		true,			'main body > main html > main document > main window'],
			['keydown', 3,	'wf window',		'wf window',		'wf body',	'wf body',			true,			'wf body > wf html > wf document > wf window'],
		]);
	});

	// this scenario is the same as the main scenario above — fragment's body can't be implicitly focused in a new way other than by focusing the main body
	// test.skip('fragment keydown handling (<body>)', () => {});

	test('main keydown handling (<input>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		await page.locator('#focusableInput').click();

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
			// type, 		phase, source, 				currentTarget, 	target, 		activeElement, isTrusted, composedPath
			['focus',		1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focus',		1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focus',		1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focus',		1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	3,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	3,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	3,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['focusin',	3,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		3,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		3,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		3,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['click',		3,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window']
		]);

		await page.evaluate(() => (window.eventLog.length = 0));
		eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		await page.keyboard.press('x');

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
			// type, 		phase, source, 				currentTarget, 	target, 		activeElement, isTrusted, composedPath
			['keydown',	1,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	1,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	1,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	1,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	2,	'input',					'input',				'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	2,	'input',					'input',				'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	3,	'main body',			'main body',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	3,	'main html',			'main html',		'input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	3,	'main document',	'main document','input',	'input',				true,			'input > section > main body > main html > main document > main window'],
			['keydown',	3,	'main window',		'main window',	'input',	'input',				true,			'input > section > main body > main html > main document > main window']
		]);
	});

	test('fragment keydown handling (<input>)', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		// oddly webkit refuses to click on the input and claims that the following:
		//   <web-fragment fragment-id="test.reframed-event-registration"></web-fragment> intercepts pointer events
		// which doesn't make sense — `{force :true}` helps to overcome this issue
		// eslint-disable-next-line playwright/no-force-option
		await fragment.locator('#wfFocusableInput').click({ force: true });

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
			// type, 	phase, source, 					currentTarget, 		target, 				activeElement, 	isTrusted, composedPath
			['focus',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focus',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focus',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focus',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focus',		1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focus',		1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focus',		1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focus',		1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	3,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	3,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	3,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	3,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['focusin',	3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['focusin',	3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		3,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		3,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		3,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		3,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['click',		3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['click',		3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
		]);

		await page.evaluate(() => (window.eventLog.length = 0));
		eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		await page.keyboard.press('x');

		eventLog = await page.evaluate(() => window.eventLog);
		// prettier-ignore
		expect(eventLog).toEqual([
			// type, 	phase, source, 				currentTarget, 			target, 				activeElement, 	isTrusted, composedPath
			['keydown',	1,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	1,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	1,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	1,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	1,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	1,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	1,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	1,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	2,	'input',					'input',					'input',				'input',				true,			'input > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
			['keydown',	2,	'input',					'input',					'input',				'input',				true,			'input > section > wf body > wf html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > body > html > [object HTMLDocument] > [object Window]'],
			['keydown',	3,	'wf body',				'wf body',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	3,	'wf html',				'wf html',				'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	3,	'wf document',		'wf document',		'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	3,	'wf window',			'wf window',			'input',				'input',				true,			'input > section > wf body > wf html > wf document > wf window'],
			['keydown',	3,	'main body',			'main body',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	3,	'main html',			'main html',			'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	3,	'main document',	'main document',	'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window'],
			['keydown',	3,	'main window',		'main window',		'web-fragment',	'web-fragment',	true,			'input > section > body > html > wf-document > [object ShadowRoot] > web-fragment-host > [object ShadowRoot] > web-fragment > main body > main html > main document > main window']
		]);
	});

	test('custom event window dispatch', async ({ page }) => {
		let eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(0);

		await fragmentContext.evaluate(() => window.dispatchEvent(new CustomEvent('myCustomEvent')));

		eventLog = await page.evaluate(() => window.eventLog);
		expect(eventLog).toHaveLength(2);
		expect(eventLog).toEqual([
			['myCustomEvent', 2, 'wf window', 'wf window', 'wf window', 'wf body', false, 'wf window'],
			['myCustomEvent', 2, 'wf window', 'wf window', 'wf window', 'wf body', false, 'wf window'],
		]);
	});

	test('a listener registered with an AbortSignal is removed when the signal is aborted', async ({ page }) => {
		type AbortTest = { controller: AbortController; calls: number };
		const getCalls = () =>
			fragmentContext.evaluate(() => (window as unknown as { abortTest: AbortTest }).abortTest.calls);

		// reframed moves the fragment's window resize listener to the main window
		await fragmentContext.evaluate(() => {
			const abortTest: AbortTest = { controller: new AbortController(), calls: 0 };
			(window as unknown as { abortTest: AbortTest }).abortTest = abortTest;
			window.addEventListener('resize', () => abortTest.calls++, { signal: abortTest.controller.signal });
		});

		await page.setViewportSize({ width: 900, height: 700 });
		await expect.poll(getCalls).toBeGreaterThan(0);

		await step('aborting the signal removes the listener, also after a garbage collection', async () => {
			// WebKit used to garbage-collect the signal that reframed derived from the app's signal,
			// after which aborting the app's signal no longer removed the listener from the main window
			await page.requestGC();
			await fragmentContext.evaluate(() =>
				(window as unknown as { abortTest: AbortTest }).abortTest.controller.abort(),
			);
			const callsAfterAbort = await getCalls();

			await page.setViewportSize({ width: 1000, height: 700 });
			// eslint-disable-next-line playwright/no-wait-for-timeout
			await page.waitForTimeout(200);
			expect(await getCalls()).toBe(callsAfterAbort);
		});
	});

	test('a listener registered with { once: true } runs once, whichever target the event reaches first', async ({
		page,
	}) => {
		type OnceTest = Record<
			'keydown' | 'click' | 'hashchange' | 'removed' | 'addedTwice' | 'onceThenPlain' | 'plainThenOnce',
			number
		>;
		const getCalls = () => fragmentContext.evaluate(() => (window as unknown as { onceTest: OnceTest }).onceTest);

		// reframed registers a listener of the fragment's window or document on more than one target
		await fragmentContext.evaluate(() => {
			const onceTest: OnceTest = {
				keydown: 0,
				click: 0,
				hashchange: 0,
				removed: 0,
				addedTwice: 0,
				onceThenPlain: 0,
				plainThenOnce: 0,
			};
			(window as unknown as { onceTest: OnceTest }).onceTest = onceTest;
			window.addEventListener('keydown', () => onceTest.keydown++, { once: true });
			document.addEventListener('click', () => onceTest.click++, { once: true });
			window.addEventListener('hashchange', () => onceTest.hashchange++, { once: true });

			const removed = () => onceTest.removed++;
			window.addEventListener('keydown', removed, { once: true });
			window.removeEventListener('keydown', removed);

			const addedTwice = () => onceTest.addedTwice++;
			window.addEventListener('keydown', addedTwice, { once: true });
			window.addEventListener('keydown', addedTwice, { once: true });

			// A browser ignores the second call for the same listener, event and phase, so the first call decides.
			const onceThenPlain = () => onceTest.onceThenPlain++;
			window.addEventListener('keydown', onceThenPlain, { once: true });
			window.addEventListener('keydown', onceThenPlain);

			const plainThenOnce = () => onceTest.plainThenOnce++;
			window.addEventListener('keydown', plainThenOnce);
			window.addEventListener('keydown', plainThenOnce, { once: true });
		});

		await step('an event of the main document, and then one of the fragment', async () => {
			// a keydown on the main <body> is retargeted to the fragment's window
			await page.keyboard.press('x');
			// a click on the main <html> is retargeted to the fragment's document
			await page.locator('html').click({ position: { x: 0, y: 0 } });
			expect(await getCalls()).toEqual({
				keydown: 1,
				click: 1,
				hashchange: 0,
				removed: 0,
				addedTwice: 1,
				onceThenPlain: 1,
				plainThenOnce: 1,
			});

			await fragment.locator('h2').click();
			await fragment.locator('#wfFocusableInput').press('y');
			expect(await getCalls()).toEqual({
				keydown: 1,
				click: 1,
				hashchange: 0,
				removed: 0,
				addedTwice: 1,
				onceThenPlain: 1,
				plainThenOnce: 2,
			});
		});

		await step('an event of the fragment, and then one of the main window', async () => {
			await fragmentContext.evaluate(() => {
				location.hash = 'from-the-fragment';
			});
			await expect.poll(async () => (await getCalls()).hashchange).toBe(1);
			await page.evaluate(() => {
				location.hash = 'from-the-app-shell';
			});
			// eslint-disable-next-line playwright/no-wait-for-timeout
			await page.waitForTimeout(200);
			expect((await getCalls()).hashchange).toBe(1);
		});
	});

	test("an error that a listener of the fragment's window or document throws is reported to the fragment's window", async ({
		page,
	}) => {
		type ErrorTest = { heard: string[] };
		const getAppShellErrors = () =>
			page.evaluate(() => (window as unknown as { appShellErrors: string[] }).appShellErrors);
		const getFragmentErrors = () =>
			fragmentContext.evaluate(() => (window as unknown as { errorTest: ErrorTest }).errorTest.heard);

		await page.evaluate(() => {
			const appShellErrors: string[] = [];
			(window as unknown as { appShellErrors: string[] }).appShellErrors = appShellErrors;
			window.addEventListener('error', (event) => {
				appShellErrors.push(event.error?.message ?? event.message);
				event.preventDefault();
			});
		});
		await fragmentContext.evaluate(() => {
			const errorTest: ErrorTest = { heard: [] };
			(window as unknown as { errorTest: ErrorTest }).errorTest = errorTest;
			window.addEventListener('error', (event) => {
				errorTest.heard.push(`listener: ${event.error.message}`);
				event.preventDefault();
			});
			window.onerror = (_message, _source, _line, _column, error) =>
				void errorTest.heard.push(`onerror: ${error!.message}`);

			const failIn = (name: string) => () => {
				throw new Error(name);
			};
			window.addEventListener('keydown', failIn('keydown listener of window'));
			document.addEventListener('keydown', failIn('keydown listener of document with once'), { once: true });
			document.onkeydown = failIn('document.onkeydown');
			window.addEventListener('message', failIn('message listener of window with once'), { once: true });
			window.onmessage = failIn('window.onmessage');
		});

		await step("an event of the app shell's document, which listeners on its document and window pass on", async () => {
			// a keydown on the app shell's <body> is retargeted to the fragment's document and window
			await page.keyboard.press('x');
			await expect
				.poll(getFragmentErrors)
				.toEqual([
					'listener: keydown listener of document with once',
					'onerror: keydown listener of document with once',
					'listener: document.onkeydown',
					'onerror: document.onkeydown',
					'listener: keydown listener of window',
					'onerror: keydown listener of window',
				]);
		});

		await step("an event of the fragment's DOM", async () => {
			await fragmentContext.evaluate(() => (window as unknown as { errorTest: ErrorTest }).errorTest.heard.splice(0));
			await fragment.locator('#wfFocusableInput').press('y');
			await expect
				.poll(getFragmentErrors)
				.toEqual([
					'listener: document.onkeydown',
					'onerror: document.onkeydown',
					'listener: keydown listener of window',
					'onerror: keydown listener of window',
				]);
		});

		await step("an event of the fragment's own window", async () => {
			await fragmentContext.evaluate(() => {
				(window as unknown as { errorTest: ErrorTest }).errorTest.heard.splice(0);
				window.postMessage('to the fragment itself', '*');
			});
			await expect
				.poll(getFragmentErrors)
				.toEqual([
					'listener: message listener of window with once',
					'onerror: message listener of window with once',
					'listener: window.onmessage',
					'onerror: window.onmessage',
				]);
		});

		await step("ensure the app shell's window got none of them", async () => {
			expect(await getAppShellErrors()).toEqual([]);
		});
	});

	test('storage listeners get what other documents store, such as the app shell, and not what the fragment stores', async ({
		page,
	}) => {
		type StorageTest = { log: string[] };
		const getLog = () =>
			fragmentContext.evaluate(() => (window as unknown as { storageTest: StorageTest }).storageTest.log);

		await fragmentContext.evaluate(() => {
			const storageTest: StorageTest = { log: [] };
			(window as unknown as { storageTest: StorageTest }).storageTest = storageTest;
			const keyAndArea = (event: StorageEvent) => `${event.key} ${event.storageArea === localStorage}`;
			window.addEventListener('storage', (event) => storageTest.log.push(`listener ${keyAndArea(event)}`));
			window.onstorage = (event) => storageTest.log.push(`onstorage ${keyAndArea(event)}`);
			// like every page, the fragment doesn't get an event for what it stores itself
			localStorage.setItem('stored-by-the-fragment', '1');
		});
		await page.evaluate(() => localStorage.setItem('stored-by-the-app-shell', '1'));

		await expect
			.poll(getLog)
			.toEqual(['listener stored-by-the-app-shell true', 'onstorage stored-by-the-app-shell true']);

		await step('another fragment stores', async () => {
			// an unbound copy of the fragment, which is a document of its own
			await page.evaluate(() => {
				const copy = document.createElement('web-fragment');
				copy.id = 'another-fragment';
				copy.setAttribute('fragment-id', 'test.reframed-event-registration');
				copy.setAttribute('src', '/reframed-event-registration/');
				document.body.append(copy);
			});
			await expect(page.locator('#another-fragment h2')).toHaveText('reframed-event-registration fragment');
			const isAnotherFragment = (frame: Frame) => frame !== fragmentContext && frame.name() === fragmentContext.name();
			await expect.poll(() => page.frames().filter(isAnotherFragment).length).toBe(1);

			await page
				.frames()
				.find(isAnotherFragment)!
				.evaluate(() => localStorage.setItem('stored-by-another-fragment', '1'));
			await expect
				.poll(getLog)
				.toEqual([
					'listener stored-by-the-app-shell true',
					'onstorage stored-by-the-app-shell true',
					'listener stored-by-another-fragment true',
					'onstorage stored-by-another-fragment true',
				]);
		});
	});

	test('removeEventListener removes listeners from the window, document, <html> and <body>', async ({ page }) => {
		type RemoveTest = { calls: string[] };
		await fragmentContext.evaluate(() => {
			const removeTest: RemoveTest = { calls: [] };
			(window as unknown as { removeTest: RemoveTest }).removeTest = removeTest;
			const targets = { window, document, html: document.documentElement, body: document.body };
			for (const [name, target] of Object.entries(targets)) {
				const listener = () => removeTest.calls.push(name);
				target.addEventListener('keydown', listener);
				target.removeEventListener('keydown', listener);
			}
		});

		// a keydown on the main <body> is retargeted to the fragment's window, document, <html> and <body>
		await page.keyboard.press('x');
		await expect.poll(() => page.evaluate(() => window.eventLog.length)).toBeGreaterThan(0);

		expect(
			await fragmentContext.evaluate(() => (window as unknown as { removeTest: RemoveTest }).removeTest.calls),
		).toEqual([]);
	});

	test('listener objects get their handleEvent() called like in a standalone page', async ({ page }) => {
		type ListenerObjectTest = { calls: string[] };
		await fragmentContext.evaluate(() => {
			const calls: string[] = [];
			(window as unknown as { listenerObjectTest: ListenerObjectTest }).listenerObjectTest = { calls };

			class KeyListener {
				constructor(private name: string) {}
				handleEvent(event: Event) {
					calls.push(`${this.name}: ${event.currentTarget === window ? 'window' : 'other'}`);
				}
			}

			// all of these share a single handleEvent() function
			const removed = new KeyListener('removed');
			window.addEventListener('keydown', new KeyListener('first'));
			window.addEventListener('keydown', removed);
			window.addEventListener('keydown', new KeyListener('second'));
			window.removeEventListener('keydown', removed);

			// handleEvent() is looked up when the event happens
			const replaced = new KeyListener('replaced');
			window.addEventListener('keydown', replaced);
			replaced.handleEvent = () => calls.push('replacement');
		});

		await page.keyboard.press('x');
		await expect.poll(() => page.evaluate(() => window.eventLog.length)).toBeGreaterThan(0);

		expect(
			await fragmentContext.evaluate(
				() => (window as unknown as { listenerObjectTest: ListenerObjectTest }).listenerObjectTest.calls,
			),
		).toEqual(['first: window', 'second: window', 'replacement']);
	});
});
