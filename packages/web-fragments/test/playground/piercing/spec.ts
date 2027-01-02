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

		for (const removal of ['in the task in which it was inserted', '100 ms after it was inserted']) {
			test(`should destroy the fragment if its <web-fragment> is removed ${removal}, before the fragment is ready`, async ({
				page,
			}) => {
				const iframes = page.locator('iframe[name="wf:test.piercing"]');
				const fetches = countFetchesOfTheFragment(page);
				const releaseFragment = await openWithFragmentOnHold(page);

				await step('the app shell inserts a <web-fragment>, and removes it before the fragment is ready', async () => {
					await insertWebFragment(page, { remove: removal.startsWith('in the task') ? 'in the same task' : 'later' });
				});

				await step('nothing of the fragment is left, and the element fires no event', async () => {
					await expect(iframes).toHaveCount(0);
					await expect(fragmentHost).toHaveCount(0);
					expect(await page.evaluate(() => window.__webFragment.shadowRoot!.childElementCount)).toBe(0);
					releaseFragment();
					// by now the fragment would have been ready, and the element would have fired load
					await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
					expect(await getWebFragmentEvents(page)).toEqual([]);
					await expect(iframes).toHaveCount(0);
				});

				await step('the element fetches the fragment when it is inserted again', async () => {
					expect(fetches()).toBe(0);
					await page.evaluate(() => document.body.append(window.__webFragment));
					await expect(page.locator('web-fragment web-fragment-host h2')).toHaveText('Piercing style tests!');
					await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
					expect(fetches()).toBe(1);
					await expect(iframes).toHaveCount(1);
					fragmentContext = await getFragmentContext(page.locator('web-fragment'));
					expect(await fragmentContext.evaluate(() => document.querySelector('h2')!.textContent)).toBe(
						'Piercing style tests!',
					);

					await page.evaluate(() => window.__webFragment.remove());
					await expect(iframes).toHaveCount(0);
				});
			});
		}

		test('should destroy the fragment if its <web-fragment> is moved into another document before the fragment is ready', async ({
			page,
		}) => {
			const iframes = page.locator('iframe[name="wf:test.piercing"]');
			const fetches = countFetchesOfTheFragment(page);
			const releaseFragment = await openWithFragmentOnHold(page);
			await insertWebFragment(page);

			await step('the app shell moves the element into the document of an iframe', async () => {
				const left = await page.evaluate(async () => {
					const frame = document.createElement('iframe');
					document.body.append(frame);
					frame.contentDocument!.body.append(window.__webFragment);
					// The fragment can't follow the element there, and no other element can take it over. So it's gone once
					// the code that moved the element is done, and nothing moves it into the other document.
					await Promise.resolve();
					return {
						fragments: document.querySelectorAll('web-fragment-host').length,
						iframes: document.querySelectorAll('iframe[name="wf:test.piercing"]').length,
					};
				});
				expect(left).toEqual({ fragments: 0, iframes: 0 });

				releaseFragment();
				// by now the fragment would have been ready, and the element would have fired load
				await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
				expect(await getWebFragmentEvents(page)).toEqual([]);
				expect(await page.evaluate(() => window.__webFragment.shadowRoot!.childElementCount)).toBe(0);
				await expect(iframes).toHaveCount(0);
			});

			await step('the element fetches the fragment when it is moved back', async () => {
				expect(fetches()).toBe(0);
				await page.evaluate(() => document.body.append(window.__webFragment));
				await expect(page.locator('web-fragment web-fragment-host h2')).toHaveText('Piercing style tests!');
				await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
				expect(fetches()).toBe(1);
				await expect(iframes).toHaveCount(1);
			});
		});

		// like a framework that renders a list or a route again: the element leaves, and a new one comes, in one task
		for (const order of ['remove the old element first', 'insert the new element first'] as const) {
			test(`should portal the fragment into the <web-fragment> that replaces another one before the fragment is ready (${order})`, async ({
				page,
			}) => {
				const fetches = countFetchesOfTheFragment(page);
				const releaseFragment = await openWithFragmentOnHold(page);
				await insertWebFragment(page);
				const eventsOfTheFirst = await page.evaluateHandle(() => window.__webFragmentEvents);
				await insertWebFragment(page, { replace: order });
				// by now the first element would have destroyed the fragment, if no other element had asked for it
				await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
				releaseFragment();

				await expect(page.locator('web-fragment web-fragment-host h2')).toHaveText('Piercing style tests!');
				await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
				expect(await eventsOfTheFirst.jsonValue()).toEqual([]);
				await expect(page.locator('web-fragment')).toHaveCount(1);
				await expect(page.locator('iframe[name="wf:test.piercing"]')).toHaveCount(1);
				// the fragment is the one that the gateway pierced into the page
				expect(fetches()).toBe(0);
			});
		}

		test('should portal the fragment into a <web-fragment> that left the document for a moment before the fragment is ready', async ({
			page,
		}) => {
			const fetches = countFetchesOfTheFragment(page);
			const releaseFragment = await openWithFragmentOnHold(page);
			await insertWebFragment(page);
			// not a move: the code that removes the element waits before it inserts it again
			await page.evaluate(async () => {
				const container = document.createElement('div');
				document.body.append(container);
				window.__webFragment.remove();
				await Promise.resolve();
				container.append(window.__webFragment);
			});
			await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
			releaseFragment();

			await expect(page.locator('div > web-fragment web-fragment-host h2')).toHaveText('Piercing style tests!');
			await expect.poll(() => getWebFragmentEvents(page)).toEqual(['load']);
			// a second load event would have followed by now
			await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
			expect(await getWebFragmentEvents(page)).toEqual(['load']);
			await expect(page.locator('iframe[name="wf:test.piercing"]')).toHaveCount(1);
			expect(fetches()).toBe(0);
		});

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
			await expect(page.locator('iframe[name="wf:test.piercing"]')).toHaveCount(1);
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
	// with or without the marker of reframed's iframe
	await page.route(/\/piercing\/(\?|$)/, async (route) => {
		const request = route.request();
		if (request.isNavigationRequest() && request.frame() !== page.mainFrame()) {
			iframeRequested.resolve();
			await iframeReleased.promise;
		}
		// the request is gone if the iframe was removed meanwhile
		await route.fallback().catch(() => {});
	});
	await page.goto('/piercing/', { waitUntil: 'domcontentloaded' });
	await iframeRequested.promise;
	return () => iframeReleased.resolve();
}

/**
 * Inserts a `<web-fragment>` for the pierced fragment as `window.__webFragment`, and records its load and error events
 * in `window.__webFragmentEvents`.
 *
 * @param options.remove removes the element again: in the task that inserts it, or 100 ms later
 * @param options.replace removes the element that was inserted before, in the task that inserts the new one
 */
function insertWebFragment(
	page: Page,
	options: {
		remove?: 'in the same task' | 'later';
		replace?: 'remove the old element first' | 'insert the new element first';
	} = {},
) {
	return page.evaluate(async ({ remove, replace }) => {
		const replaced = window.__webFragment;
		if (replace === 'remove the old element first') replaced.remove();
		const webFragment = document.createElement('web-fragment');
		webFragment.setAttribute('fragment-id', 'test.piercing');
		const events: string[] = (window.__webFragmentEvents = []);
		for (const type of ['load', 'error']) webFragment.addEventListener(type, () => events.push(type));
		document.body.appendChild(webFragment);
		window.__webFragment = webFragment;
		if (replace === 'insert the new element first') replaced.remove();
		if (remove === 'later') await new Promise((resolve) => setTimeout(resolve, 100));
		if (remove) webFragment.remove();
	}, options);
}

/** Counts the requests for the html of the fragment that the page makes. A pierced fragment needs none. */
function countFetchesOfTheFragment(page: Page) {
	let fetches = 0;
	page.on('request', (request) => {
		if (request.headers()['x-fragment-mode'] === 'embedded') fetches++;
	});
	return () => fetches;
}

const getWebFragmentEvents = (page: Page) => page.evaluate(() => window.__webFragmentEvents);

async function getLiBeforeContent(index: number) {
	return fragmentHost
		.locator(`li:nth-child(${index})`)
		.evaluate((el) => window.getComputedStyle(el, '::before').content.replaceAll('"', ''));
}

// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	test('should portal a pierced fragment into a <web-fragment> that was inserted before initializeWebFragments()', async ({
		page,
	}) => {
		await page.goto('/piercing/#insert-before-initialize');

		// the locator goes through the shadow root of <web-fragment>, so it finds the host only once it's portaled
		const portaledHost = page.locator('web-fragment web-fragment-host');
		await expect(portaledHost.locator('h2')).toHaveText('Piercing style tests!');
		await expect(portaledHost).not.toHaveAttribute('data-piercing');
		await expect(page.locator('web-fragment-host')).toHaveCount(1);
		await expect.poll(() => page.evaluate('window.earlyFragmentLoaded')).toBe(true);
	});
