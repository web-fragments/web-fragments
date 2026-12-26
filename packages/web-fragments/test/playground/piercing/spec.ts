import { test, expect, Locator, Frame, Page } from '@playwright/test';
const { beforeEach, describe, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let fragmentHost: Locator;
let fragmentContext: Frame;

declare global {
	interface Window {
		/** the element that a test inserted last, and the load and error events that it fired */
		__webFragment: HTMLElement;
		__webFragmentEvents: string[];
	}
}

// Only run these tests if piercing is enabled
// All of these tests assume that the host was pierced.
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	describe('piercing', () => {
		beforeEach(async ({ page }) => {
			await page.goto('/piercing/');

			// we use web-fragment-host because piercing needs to be triggered manually in this test
			fragmentHost = page.locator('web-fragment-host');

			// wait for the fragment-host to load
			await expect(fragmentHost.locator('h2')).toHaveText('Piercing style tests!');

			fragmentContext = await getFragmentContext(fragmentHost);

			expect(await fragmentContext.evaluate(`document.querySelector('h2').textContent`)).toBe('Piercing style tests!');
		});

		test('should have default WF styles before piercing', async () => {
			await expect(fragmentHost).toHaveCSS('display', 'block');
		});

		test('should fire load on <web-fragment> once the already loaded fragment is portaled into it', async ({
			page,
		}) => {
			await expect.poll(() => fragmentContext.evaluate(() => document.readyState)).toBe('complete');

			const loadEvent = await page.evaluate(
				() =>
					new Promise((resolve) => {
						const webFragment = document.createElement('web-fragment');
						webFragment.setAttribute('fragment-id', 'test.piercing');
						document.body.appendChild(webFragment);

						webFragment.addEventListener('load', () =>
							resolve({ portaled: webFragment.shadowRoot!.querySelector('web-fragment-host') !== null }),
						);
						webFragment.addEventListener('error', (event) => resolve({ error: event.message }));
					}),
			);

			expect(loadEvent).toEqual({ portaled: true });
		});

		for (const inserted of ['the same <web-fragment>', 'another <web-fragment>']) {
			test(`should leave the fragment in the document if its <web-fragment> is removed before the fragment is ready, until ${inserted} is inserted`, async ({
				page,
			}) => {
				const iframes = page.locator('iframe[name="wf:piercing"]');
				const releaseFragment = await openWithFragmentOnHold(page);

				await step('the app shell inserts a <web-fragment>, and removes it before the fragment is ready', async () => {
					await insertWebFragment(page);
					await page.evaluate(() => window.__webFragment.remove());
					releaseFragment();
				});

				await step('the fragment stays where the gateway put it, and the element fires no event', async () => {
					fragmentContext = await getFragmentContext(fragmentHost);
					await expect.poll(() => fragmentContext.evaluate(() => document.readyState)).toBe('complete');
					// the load event of the element would follow in a task of its own
					await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
					await expect(fragmentHost).toHaveCount(1);
					expect(await page.evaluate(() => window.__webFragment.shadowRoot!.childElementCount)).toBe(0);
					expect(await getWebFragmentEvents(page)).toEqual([]);
				});

				await step(`${inserted} gets the fragment, and its removal destroys the fragment`, async () => {
					if (inserted.startsWith('the same')) await page.evaluate(() => document.body.append(window.__webFragment));
					else await insertWebFragment(page);
					await expect(page.locator('web-fragment web-fragment-host')).toHaveCount(1);
					await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
					await expect(iframes).toHaveCount(1);

					await page.evaluate(() => window.__webFragment.remove());
					await expect(iframes).toHaveCount(0);
					await expect(fragmentHost).toHaveCount(0);
				});
			});
		}

		test('should portal the fragment into a <web-fragment> that is moved before the fragment is ready', async ({
			page,
		}) => {
			const releaseFragment = await openWithFragmentOnHold(page);
			await insertWebFragment(page);
			// a move disconnects the element and connects it again, so it asks for the fragment twice
			await page.evaluate(() => document.body.prepend(window.__webFragment));
			releaseFragment();

			await expect(page.locator('web-fragment web-fragment-host')).toHaveCount(1);
			await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
			// a second load event would follow in a task of its own
			await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
			expect(await getWebFragmentEvents(page)).toEqual(['load']);
			await expect(page.locator('iframe[name="wf:piercing"]')).toHaveCount(1);
		});

		test('should preserve styles throughout portaling', async ({ page }) => {
			await step('should have initial app styles set', async () => {
				expect(await getLiBeforeContent(1)).toBe('✅');
				expect(await getLiBeforeContent(2)).toBe('✅');
				expect(await getLiBeforeContent(3)).toBe('⏳');
				expect(await getLiBeforeContent(4)).toBe('⏳');
				expect(await getLiBeforeContent(5)).toBe('✅');
				expect(await getLiBeforeContent(6)).toBe('✅');
				expect(await getLiBeforeContent(7)).toBe('⏳');
				expect(await getLiBeforeContent(8)).toBe('⏳');
				expect(await getLiBeforeContent(9)).toBe('✅');
				expect(await getLiBeforeContent(10)).toBe('⏳');
				expect(await getLiBeforeContent(11)).toBe('⏳');
			});

			await page.locator('button#portal-fragment').click();

			await step('should preserve all styles after portaling', async () => {
				expect(await getLiBeforeContent(1)).toBe('✅');
				expect(await getLiBeforeContent(2)).toBe('✅');
				expect(await getLiBeforeContent(3)).toBe('⏳');
				expect(await getLiBeforeContent(4)).toBe('⏳');
				expect(await getLiBeforeContent(5)).toBe('✅');
				// TODO: external style inserted before portaling are not being preserved in safari
				//expect(await getLiBeforeContent(6)).toBe('✅');
				//expect(await getLiBeforeContent(7)).toBe('⏳');
				//expect(await getLiBeforeContent(8)).toBe('⏳');
				expect(await getLiBeforeContent(9)).toBe('✅');
				expect(await getLiBeforeContent(10)).toBe('⏳');
				expect(await getLiBeforeContent(11)).toBe('⏳');
			});

			// WebKit loads an external stylesheet again when its <link> moves, and the button's listener needs the sheet
			await expect
				.poll(() => fragmentContext.evaluate(() => !!document.querySelector<HTMLLinkElement>('#external-style')!.sheet))
				.toBe(true);
			await fragmentHost.locator('button#update-styles').click();

			await step('should support updating styles after portaling', async () => {
				expect(await getLiBeforeContent(1)).toBe('✅');
				expect(await getLiBeforeContent(2)).toBe('✅');
				expect(await getLiBeforeContent(3)).toBe('✅');
				expect(await getLiBeforeContent(4)).toBe('✅');
				expect(await getLiBeforeContent(5)).toBe('✅');
				// TODO: external style inserted before portaling are not being preserved in safari
				//expect(await getLiBeforeContent(6)).toBe('✅');
				//expect(await getLiBeforeContent(7)).toBe('✅');
				//expect(await getLiBeforeContent(8)).toBe('✅');
				expect(await getLiBeforeContent(9)).toBe('✅');
				//expect(await getLiBeforeContent(10)).toBe('✅');
				//expect(await getLiBeforeContent(11)).toBe('✅');
			});
		});
	});

/**
 * Loads the page again, and holds the document of the fragment's iframe back, so that the pierced fragment isn't ready.
 *
 * @returns a function that lets the fragment get ready
 */
async function openWithFragmentOnHold(page: Page) {
	const iframeRequested = Promise.withResolvers<void>();
	const iframeReleased = Promise.withResolvers<void>();
	await page.route('/piercing/', async (route) => {
		const request = route.request();
		if (request.isNavigationRequest() && request.frame() !== page.mainFrame()) {
			iframeRequested.resolve();
			await iframeReleased.promise;
		}
		await route.fallback();
	});
	await page.goto('/piercing/', { waitUntil: 'domcontentloaded' });
	await iframeRequested.promise;
	return () => iframeReleased.resolve();
}

/** Inserts a `<web-fragment>` for the pierced fragment as `window.__webFragment`, and records its load and error events. */
function insertWebFragment(page: Page) {
	return page.evaluate(() => {
		const webFragment = document.createElement('web-fragment');
		webFragment.setAttribute('fragment-id', 'piercing');
		const events: string[] = (window.__webFragmentEvents = []);
		for (const type of ['load', 'error']) webFragment.addEventListener(type, () => events.push(type));
		document.body.appendChild(webFragment);
		window.__webFragment = webFragment;
	});
}

const getWebFragmentEvents = (page: Page) => page.evaluate(() => window.__webFragmentEvents);

async function getLiBeforeContent(index: number) {
	return fragmentHost
		.locator(`li:nth-child(${index})`)
		.evaluate((el) => window.getComputedStyle(el, '::before').content.replaceAll('"', ''));
}
