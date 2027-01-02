import { test, expect, Page } from '@playwright/test';
const { beforeEach, describe, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

const frameSelector = 'iframe[name="__privateStripeFrame1234"]';

describe('nested iframes', () => {
	beforeEach(async ({ page }) => {
		await page.goto('/nested-iframes/');

		await step('ensure the test harness app loaded', async () => {
			await expect(page).toHaveTitle('WF Playground: nested-iframes');
			await expect(page.locator('h1')).toHaveText('WF Playground: nested-iframes');
		});
	});

	test('a cross-origin iframe inserted by a fragment can find itself in its parent window', async ({ page }) => {
		const fragment = page.locator('web-fragment');

		await expect(fragment.locator('#frame-ready')).toBeChecked();
		await expect(fragment.locator('#frame-mounted')).toBeChecked();
		await expect(fragment.locator('#frame-error')).toBeEmpty();
		await expect(page.frameLocator(frameSelector).locator('#status')).toHaveText('Card number');
	});

	test('the iframe renders where the fragment inserted it', async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();

		const container = await fragment.locator('#payment-element').boundingBox();
		const iframe = await page.locator(frameSelector).boundingBox();
		expect(container).not.toBeNull();
		expect(iframe).not.toBeNull();

		// the container has a 1px border and is sized by the iframe
		expect(iframe!.x).toBe(container!.x + 1);
		expect(iframe!.y).toBe(container!.y + 1);
		expect(iframe!.width).toBe(container!.width - 2);
		expect(iframe!.height).toBeGreaterThan(1);
		expect(iframe!.height).toBe(container!.height - 2);
	});

	test("a named iframe in the fragment's html can be found by name and renders in place", async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();

		const staticFrame = page.locator('iframe[name="static-frame"]');
		expect(await staticFrame.evaluate((iframe) => iframe.getRootNode() === document)).toBe(true);
		expect(
			await page.evaluate(
				() => (window.frames as unknown as Record<string, Window | undefined>)['static-frame'] !== undefined,
			),
		).toBe(true);
		await expect(page.frameLocator('iframe[name="static-frame"]').locator('body')).toHaveText('static iframe');

		const container = await fragment.locator('#static-frame-container').boundingBox();
		const iframe = await staticFrame.boundingBox();
		expect(iframe!.x).toBe(container!.x);
		expect(iframe!.y).toBe(container!.y);
	});

	test('the iframe is removed when the fragment removes it from its DOM', async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();
		await expect(page.locator(frameSelector)).toHaveCount(1);

		await fragment.locator('#unmount').click();

		await expect(page.locator(frameSelector)).toHaveCount(0);
		expect(await page.evaluate(() => window.length)).toBe(2); // the fragment's hidden reframed iframe and static-frame
	});

	test('the fragment can use the iframe as a reference node, like frameworks do', async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();

		await fragment.locator('#insert-before-frame').click();
		await expect(fragment.locator('#note')).toHaveText('inserted before the iframe');
		const note = await fragment.locator('#note').boundingBox();
		const iframe = await page.locator(frameSelector).boundingBox();
		expect(note!.y).toBeLessThan(iframe!.y);

		await fragment.locator('#remove-frame').click();
		await expect(page.locator(frameSelector)).toHaveCount(0);
		await expect(fragment.locator('#note')).toHaveCount(1);
	});

	test('named iframes inserted together with other nodes can be found by name', async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();

		const fragmentContext = await getFragmentContext(fragment);
		await fragmentContext.evaluate(() => {
			const namedIframe = (name: string) => Object.assign(document.createElement('iframe'), { name });
			const container = document.createElement('div');
			const sibling = document.createElement('span');
			document.body.appendChild(container);
			container.append(namedIframe('appended-frame'), sibling);
			sibling.before('text', namedIframe('before-frame'));
			sibling.after(namedIframe('after-frame'));
		});

		for (const name of ['appended-frame', 'before-frame', 'after-frame']) {
			expect(await page.evaluate((name) => name in window.frames, name)).toBe(true);
		}
	});

	test('the iframe keeps working when the app shell moves the fragment', async ({ page }) => {
		const fragment = page.locator('web-fragment');
		await expect(fragment.locator('#frame-mounted')).toBeChecked();
		await fragment.locator('#frame-mounted').uncheck();

		await page.evaluate(() => document.body.prepend(document.querySelector('web-fragment')!));

		// The browser loads an iframe again when it's inserted again. So the iframe repeats its check, and its handshake
		// with the fragment, which has to be alive for that.
		await expect(fragment.locator('#frame-mounted')).toBeChecked();
		await expect(fragment.locator('#frame-error')).toBeEmpty();
		await expect(page.locator(frameSelector)).toHaveCount(1);
		await expectIframeInPlace(page);
	});

	test('the fragment can replace the property of its window that a named iframe is found by', async ({ page }) => {
		const fragmentContext = await getFragmentContext(page.locator('web-fragment'));
		const result = await fragmentContext.evaluate(() => {
			const container = document.createElement('div');
			container.innerHTML = '<iframe name="replaced-name"></iframe>';
			document.body.append(container);
			const frames = window as unknown as Record<string, unknown>;
			const before = typeof frames['replaced-name'];
			frames['replaced-name'] = 'mine';
			container.remove();
			return [before, frames['replaced-name']];
		});
		expect(result).toEqual(['object', 'mine']);
	});

	test('the iframe is removed when the fragment is destroyed', async ({ page }) => {
		await expect(page.locator('web-fragment').locator('#frame-mounted')).toBeChecked();

		await page.evaluate(() => document.querySelector('web-fragment')!.remove());

		await expect(page.locator(frameSelector)).toHaveCount(0);
		expect(await page.evaluate(() => window.length)).toBe(0);
	});
});

describe('nested iframes in a fragment that is portaled', () => {
	beforeEach(async ({ page }) => {
		await page.goto('/nested-iframes-portaled/');
		await expect(page).toHaveTitle('WF Playground: nested-iframes-portaled');
	});

	test('the iframe finds itself in its parent window and renders in place after portaling', async ({ page }) => {
		await portalAndCheckIframe(page);
		await expect(page.locator(frameSelector)).toHaveCount(1);
	});

	test('the iframe inserted by a pierced fragment before it is portaled keeps working', async ({ page }) => {
		test.skip(process.env.PIERCING === 'false', 'only a pierced fragment runs before it is portaled');

		const fragmentHost = page.locator('body > web-fragment-host');
		await expect(fragmentHost.locator('#frame-mounted')).toBeChecked();
		await expect(fragmentHost.locator('#frame-error')).toBeEmpty();

		await portalAndCheckIframe(page);
	});
});

async function portalAndCheckIframe(page: Page) {
	await page.locator('button#portal-fragment').click();
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('#frame-mounted')).toBeChecked();
	await expect(fragment.locator('#frame-error')).toBeEmpty();

	await step('the iframe is still found by name and renders inside the fragment', () => expectIframeInPlace(page));
}

async function expectIframeInPlace(page: Page) {
	// Browsers only find iframes in the document tree by name. Chromium keeps finding an iframe that moveBefore()
	// moved into a shadow tree, so also check that the iframe is still in the document tree.
	expect(await page.locator(frameSelector).evaluate((iframe) => iframe.getRootNode() === document)).toBe(true);
	expect(
		await page.evaluate(
			() => (window.frames as unknown as Record<string, Window | undefined>)['__privateStripeFrame1234'] !== undefined,
		),
	).toBe(true);
	const container = await page.locator('web-fragment').locator('#payment-element').boundingBox();
	const iframe = await page.locator(frameSelector).boundingBox();
	expect(iframe!.y).toBe(container!.y + 1);
	expect(iframe!.width).toBe(container!.width - 2);
	await expect(page.frameLocator(frameSelector).locator('#status')).toHaveText('Card number');
}

describe('named iframes in a fragment that did not set exportNamedIframes', () => {
	test('stay in the fragment, and a warning points out the cross-origin one', async ({ page, browserName }) => {
		const warnings: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'warning' && message.text().includes('exportNamedIframes')) warnings.push(message.text());
		});

		await page.goto('/nested-iframes-not-exported/');
		await expect(page).toHaveTitle('WF Playground: nested-iframes-not-exported');
		const fragment = page.locator('web-fragment');

		// without the opt-in, Stripe's stand-in fails like on main: Firefox lists shadow-tree iframes in the parent's
		// window.frames, so there the iframe's own check passes, but the fragment can't look the iframe up by name
		await expect(fragment.locator('#frame-error')).toHaveText(
			browserName === 'firefox' ? 'Frame lookup by name failed.' : "Element didn't mount normally.",
		);
		await expect(fragment.locator(frameSelector)).toHaveCount(1);
		expect(await page.evaluate(() => document.querySelectorAll('iframe[name="__privateStripeFrame1234"]').length)).toBe(
			0,
		);

		await expect.poll(() => warnings).toHaveLength(1);
		expect(warnings[0]).toContain('fragment "test.nested-iframes-not-exported"');
		expect(warnings[0]).toContain('"__privateStripeFrame1234"');
		// the same-origin static-frame doesn't need the opt-in, so it isn't mentioned
		expect(warnings[0]).not.toContain('static-frame');
	});
});
