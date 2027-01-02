import { test, expect, type Page, type Request } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext, holdRequests } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		// set by the fragment
		events: string[];
		framesOnLoad?: number;
	}
}

const PIERCING = process.env.PIERCING !== 'false';

function getFragment(page: Page) {
	return page.locator('web-fragment[fragment-id="test.pierced-nested-iframe-order"]');
}

/** What happened in the fragment so far. */
async function getEvents(page: Page) {
	// the page may not have created the fragment's context yet
	const context = page.frame({ name: 'wf:test.pierced-nested-iframe-order' });
	return (await context?.evaluate(() => window.events)) ?? ['no script has run'];
}

test('an iframe loads only after the scripts above it have run', async ({ page }) => {
	const listener = await holdRequests(page, '**/listener.js');
	const network: string[] = [];
	const nameOf = (request: Request) => new URL(request.url()).pathname.split('/').pop()!;
	page.on('request', (request) => network.push(`${nameOf(request)} requested`));
	page.on('requestfinished', (request) => network.push(`${nameOf(request)} finished`));

	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await expect(getFragment(page).getByRole('heading')).toHaveText('pierced-nested-iframe-order fragment');
	listener.release();

	await expect
		.poll(() => getEvents(page))
		.toEqual(expect.arrayContaining(['embed-dark message', 'inline message', 'blank-srcdoc message', 'named message']));
	expect(network).toContain('listener.js finished');
	expect(network.indexOf('child.html requested')).toBeGreaterThan(network.indexOf('listener.js finished'));
	await step("the fragment's html is as its endpoint sent it", async () => {
		const fragment = getFragment(page);
		await expect(fragment.locator('#embed')).toHaveAttribute(
			'src',
			'/pierced-nested-iframe-order/child.html?name=embed&theme=dark',
		);
		await expect(fragment.locator('#inline')).toHaveAttribute('srcdoc', /parent\.postMessage/);
		await expect(fragment.locator('#blank')).toHaveAttribute('src', 'about:blank');
		await expect(fragment.locator('#blank-srcdoc')).toHaveAttribute('src', 'about:blank');
		await expect(fragment.locator('#blank-srcdoc')).toHaveAttribute('srcdoc', /parent\.postMessage/);
		await expect(fragment.locator('#lazy')).toHaveAttribute('src', '/pierced-nested-iframe-order/child.html?name=lazy');
		await expect(
			fragment.locator('iframe[data-inert-src], iframe[data-inert-srcdoc], iframe[data-inert-onload]'),
		).toHaveCount(0);
	});
});

test('the onload attribute of an iframe runs once, for the page that it loads', async ({ page }) => {
	await page.goto('/pierced-nested-iframe-order/');
	await expect.poll(() => getEvents(page)).toEqual(expect.arrayContaining(['embed-dark message', 'window load']));
	await expect(getFragment(page).locator('#embed')).toHaveAttribute('data-loads', '1');
	await expect(getFragment(page).locator('#embed')).toHaveAttribute('data-realm', 'fragment');
});

test('an iframe keeps what the script below it sets on its window', async ({ page }) => {
	await page.goto('/pierced-nested-iframe-order/');
	await expect.poll(() => getEvents(page)).toEqual(expect.arrayContaining(['embed-dark message', 'window load']));
	const setByScript = await getFragment(page)
		.locator('#embed')
		.evaluate((iframe: HTMLIFrameElement) => (iframe.contentWindow as Window & { setByScript?: boolean }).setByScript);
	expect(setByScript).toBe(true);
});

test("the fragment's load event waits for its iframes, but not for lazy ones", async ({ page }) => {
	const slow = await holdRequests(page, '**/slow.html');
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');
	// give the load event some time to fire too early
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
	expect(await getEvents(page)).not.toContain('window load');

	slow.release();
	await expect.poll(() => getEvents(page)).toContain('window load');
	expect(await getEvents(page)).not.toContain('lazy message');
});

test("the fragment's load event doesn't wait for an iframe with a javascript: url", async ({ page }) => {
	await page.clock.install();
	const loaded = page.waitForEvent('requestfinished', (request) => request.url().endsWith('/slow.html'));
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await loaded;
	// well before the 10 seconds that it waits for an iframe that never loads
	await page.clock.runFor(1_000);
	await expect.poll(() => getEvents(page), { timeout: 3_000 }).toContain('window load');
	await expect(getFragment(page).locator('#script')).toHaveAttribute('src', 'javascript:void 0');
});

test("a fragment doesn't find the iframe that delays its load event", async ({ page }) => {
	await page.goto('/pierced-nested-iframe-order/');
	await expect.poll(() => getEvents(page)).toContain('window load');
	const context = await getFragmentContext(getFragment(page));
	// the fragment's own iframes are frames of the host page, so any frame here is one of ours
	expect(await context.evaluate(() => window.framesOnLoad)).toBe(0);
});

test("the fragment's load event doesn't wait for an iframe that is removed", async ({ page }) => {
	await holdRequests(page, '**/slow.html');
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');
	expect(await getEvents(page)).not.toContain('window load');

	await (await getFragmentContext(getFragment(page))).evaluate(() => document.querySelector('#slow')!.remove());
	await expect.poll(() => getEvents(page)).toContain('window load');
});

test("a fragment that is removed while its iframes load doesn't fire load much later", async ({ page }) => {
	await page.clock.install();
	await holdRequests(page, '**/slow.html');
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');

	const countLoads = await page.evaluateHandle(() => {
		const fragment = document.querySelector('web-fragment')!;
		let loads = 0;
		fragment.addEventListener('load', () => loads++);
		fragment.remove();
		return () => loads;
	});
	await page.clock.runFor(1_000);
	const loads = await countLoads.evaluate((count) => count());
	await page.clock.runFor(11_000);
	expect(await countLoads.evaluate((count) => count())).toBe(loads);
});

test("the fragment's load event waits at most 10 seconds for an iframe that never loads", async ({ page }) => {
	await page.clock.install();
	const slow = await holdRequests(page, '**/slow.html');
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');
	await page.clock.runFor(5_000);
	expect(await getEvents(page)).not.toContain('window load');

	await page.clock.runFor(6_000);
	await expect.poll(() => getEvents(page)).toContain('window load');

	// a request that is still running when the page closes counts as failed
	const loaded = page.waitForEvent('requestfinished', (request) => request.url().endsWith('/slow.html'));
	slow.release();
	await loaded;
});

/** Loads the page as if the fragment's config had set nestedIframeLoadTimeout. */
async function gotoWithLoadTimeout(page: Page, timeout: number) {
	await page.route('**/pierced-nested-iframe-order/', async (route) => {
		const request = route.request();
		if (request.headers()['x-fragment-mode'] === 'embedded') {
			const response = await route.fetch();
			const headers = { ...response.headers(), 'x-web-fragment-nested-iframe-load-timeout': String(timeout) };
			return route.fulfill({ response, headers });
		}
		if (request.frame() !== page.mainFrame()) return route.fallback();
		// fetch() doesn't send this header, which tells the gateway that this is the page
		const response = await route.fetch({ headers: { ...request.headers(), 'sec-fetch-dest': 'document' } });
		const body = (await response.text()).replace(' data-piercing=', ` nested-iframe-load-timeout="${timeout}"$&`);
		await route.fulfill({ response, body });
	});
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
}

test('nestedIframeLoadTimeout changes how long the load event waits', async ({ page }) => {
	await page.clock.install();
	const slow = await holdRequests(page, '**/slow.html');
	await gotoWithLoadTimeout(page, 60_000);
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');
	await page.clock.runFor(50_000);
	expect(await getEvents(page)).not.toContain('window load');

	await page.clock.runFor(11_000);
	await expect.poll(() => getEvents(page)).toContain('window load');

	const loaded = page.waitForEvent('requestfinished', (request) => request.url().endsWith('/slow.html'));
	slow.release();
	await loaded;
});

test('with nestedIframeLoadTimeout: Infinity, the load event always waits', async ({ page }) => {
	await page.clock.install();
	const slow = await holdRequests(page, '**/slow.html');
	await gotoWithLoadTimeout(page, Infinity);
	await expect.poll(() => getEvents(page)).toContain('embed-dark message');
	await page.clock.fastForward('01:00:00');
	expect(await getEvents(page)).not.toContain('window load');

	slow.release();
	await expect.poll(() => getEvents(page)).toContain('window load');
});

test('a script can give an iframe another url before it loads', async ({ page }) => {
	test.skip(!PIERCING, 'a fetched fragment inserts its iframes only after the scripts above them have run');
	const listener = await holdRequests(page, '**/listener.js');
	await page.goto('/pierced-nested-iframe-order/', { waitUntil: 'commit' });
	// the script above listener.js has run
	await expect.poll(() => getEvents(page)).toEqual([]);

	await (
		await getFragmentContext(getFragment(page))
	).evaluate(() => {
		document.querySelector<HTMLIFrameElement>('#embed')!.src = '/pierced-nested-iframe-order/slow.html?other';
	});
	listener.release();

	await expect.poll(() => getEvents(page)).toContain('window load');
	await expect(getFragment(page).locator('#embed')).toHaveAttribute(
		'src',
		'/pierced-nested-iframe-order/slow.html?other',
	);
	expect(await getEvents(page)).not.toContain('embed-dark message');
});
