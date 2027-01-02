import { test, expect, type Page } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		runs?: string[];
		isInitialized?: boolean;
	}
}

const isPierced = process.env.PIERCING !== 'false';

/** Opens an app shell that starts Web Fragments while the parser waits for a script above the pierced fragment. */
async function startEarly(page: Page, appShell = '') {
	const released = Promise.withResolvers<void>();
	await page.route('**/hold-back.js', async (route) => {
		await released.promise;
		await route.fulfill({ contentType: 'text/javascript', body: '' });
	});
	// requests for the fragment that the browser makes, besides the one that the gateway makes for a pierced fragment
	const requests: string[] = [];
	page.on('request', (request) => {
		if (request.headers()['x-fragment-mode'] === 'embedded') requests.push(request.url());
	});
	await page.goto(`/early-start/${appShell}`, { waitUntil: 'commit' });
	await page.getByRole('heading').waitFor({ state: 'attached' });
	// WebKit doesn't run async scripts before the page is parsed, but it runs a module that a script imports.
	await page.evaluate(() => import(document.querySelector<HTMLScriptElement>('script[type=module][async]')!.src));
	await expect.poll(() => page.evaluate(() => window.isInitialized)).toBe(true);

	return {
		release: () => released.resolve(),
		addElement: () =>
			page.evaluate(() => {
				const element = document.createElement('web-fragment');
				element.setAttribute('fragment-id', 'test.early-start');
				document.querySelector('main')!.append(element);
			}),
		/** The fragment is in its element, and was requested and run as often as expected. */
		expectOneFragment: async ({ loads = 1 } = {}) => {
			await expect(page.locator('web-fragment').getByText('fragment content')).toBeVisible();
			await page.waitForLoadState('load');
			await expect(page.getByText('fragment content')).toHaveCount(1);
			expect(await page.evaluate(() => window.runs)).toEqual(Array(loads).fill('fragment realm'));
			expect(requests).toHaveLength(isPierced ? 0 : loads);
		},
	};
}

/** Long enough for an element to request the fragment, if it doesn't wait for the pierced one. */
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));

test('elements that are defined before the parser gets to them use the pierced fragment', async ({ page }) => {
	const appShell = await startEarly(page);
	appShell.release();
	await expect(page.locator('web-fragment')).toHaveCount(1);
	await appShell.expectOneFragment();
});

test('an element that a script adds before the pierced fragment has arrived waits for it', async ({ page }) => {
	const appShell = await startEarly(page, 'end-of-body.html');
	await appShell.addElement();
	await settle(page);
	appShell.release();
	await expect(page.locator('web-fragment')).toHaveCount(1);
	await appShell.expectOneFragment();
});

test('an element that is moved while it waits still gets the pierced fragment', async ({ page }) => {
	const appShell = await startEarly(page, 'end-of-body.html');
	await appShell.addElement();
	await settle(page);
	await page.evaluate(() => document.body.prepend(document.querySelector('web-fragment')!));
	appShell.release();
	await expect(page.locator('web-fragment')).toHaveCount(1);
	await appShell.expectOneFragment();
});

test('an element that replaces one that waits gets the pierced fragment', async ({ page }) => {
	const appShell = await startEarly(page, 'end-of-body.html');
	await appShell.addElement();
	await settle(page);
	await page.evaluate(() => {
		const element = document.querySelector('web-fragment')!;
		element.replaceWith(element.cloneNode());
	});
	appShell.release();
	await expect(page.locator('web-fragment')).toHaveCount(1);
	// without piercing, the first element has run the fragment before it was replaced
	await appShell.expectOneFragment({ loads: isPierced ? 1 : 2 });
});

test('the fragment loads after the page has arrived if the pierced one never comes', async ({ page }) => {
	const appShell = await startEarly(page, 'end-of-body.html');
	// The gateway has no place for the fragment in a page without </body>. The browser adds that tag to every page that
	// we could open here, so remove the fragment as soon as it arrives.
	await page.evaluate(() => {
		new MutationObserver(() => document.querySelector('body > web-fragment-host')?.remove()).observe(document.body, {
			childList: true,
		});
	});
	await appShell.addElement();
	appShell.release();
	await expect(page.locator('web-fragment').getByText('fragment content')).toBeVisible();
});
