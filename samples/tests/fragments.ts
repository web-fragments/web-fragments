import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * A fragment that the sample hosts embed, and what a test needs to know about it.
 */
export type Fragment = {
	/** The fragment-id of the pierced fragment, which also renders its routes */
	id: string;
	/** The fragment-id of the second instance, which the host fetches when "Toggle host" is clicked */
	fetchedId: string;
	/** The host route the fragment lives on */
	path: string;
	/** A nested route of the fragment, reached with a link inside the fragment */
	detailsPath: string;
	/** The link inside the fragment that navigates to detailsPath */
	detailsLink: RegExp;
	/** Asserts that the fragment shows its main page */
	expectMainPage(fragment: Locator): Promise<void>;
	/** Asserts that the fragment shows its details page */
	expectDetailsPage(fragment: Locator): Promise<void>;
	/** The counter's value once the fragment is interactive */
	initialCount: number;
	/**
	 * Waits until the fragment is interactive, so a test can click inside it. A fragment shows its server-rendered HTML
	 * before its framework has hydrated or resumed it, and until then its buttons do nothing and its links do full page
	 * loads.
	 */
	expectReady(fragment: Locator): Promise<void>;
};

export const reactRouter: Fragment = {
	id: 'dev.web-fragments.samples.react-router',
	fetchedId: 'dev.web-fragments.samples.react-router-no-piercing',
	path: '/rr-page',
	detailsPath: '/rr-page/details',
	detailsLink: /Go to \/rr-page\/details/,
	expectMainPage: (fragment) => expect(fragment.getByText('Current Route: /rr-page', { exact: true })).toBeVisible(),
	// the details page streams its status after 500ms
	expectDetailsPage: (fragment) => expect(fragment.getByText('Success status: ok')).toBeVisible(),
	initialCount: 0,
	// the counter sets data-hydrated once React has hydrated the page
	expectReady: (fragment) => expect(fragment.locator('.counter[data-hydrated]')).toBeVisible(),
};

export const qwikV1: Fragment = {
	id: 'dev.web-fragments.samples.qwik-v1',
	fetchedId: 'dev.web-fragments.samples.qwik-v1-no-piercing',
	path: '/qwik-v1-page',
	detailsPath: '/qwik-v1-page/details',
	detailsLink: /Go to details/,
	expectMainPage: (fragment) => expect(fragment.getByText('Qwik Counter', { exact: true })).toBeVisible(),
	expectDetailsPage: (fragment) => expect(fragment.getByRole('heading', { name: 'Details Page' })).toBeVisible(),
	// a visible task adds 50 to the counter, so 50 shows that the fragment resumed
	initialCount: 50,
	// the visible task only runs once Qwik has resumed the fragment
	expectReady: (fragment) => expect(fragment.locator('.counter span')).toHaveText('50'),
};

export const qwikV2: Fragment = {
	...qwikV1,
	id: 'dev.web-fragments.samples.qwik-v2',
	fetchedId: 'dev.web-fragments.samples.qwik-v2-no-piercing',
	path: '/qwik-v2-page',
	detailsPath: '/qwik-v2-page/details',
	expectMainPage: (fragment) => expect(fragment.getByText('Qwik 2 Counter', { exact: true })).toBeVisible(),
};

export const angularV21: Fragment = {
	id: 'dev.web-fragments.samples.angular-v21',
	fetchedId: 'dev.web-fragments.samples.angular-v21-no-piercing',
	path: '/angular-v21-page',
	detailsPath: '/angular-v21-page/details',
	detailsLink: /Go to details/,
	expectMainPage: (fragment) => expect(fragment.getByText('Angular 21 Counter', { exact: true })).toBeVisible(),
	expectDetailsPage: (fragment) => expect(fragment.getByRole('heading', { name: 'Details Page' })).toBeVisible(),
	initialCount: 0,
	// the counter sets data-hydrated once Angular has hydrated the server-rendered page
	expectReady: (fragment) => expect(fragment.locator('.counter[data-hydrated]')).toBeVisible(),
};

export const angularV20: Fragment = {
	...angularV21,
	id: 'dev.web-fragments.samples.angular-v20',
	fetchedId: 'dev.web-fragments.samples.angular-v20-no-piercing',
	path: '/angular-v20-page',
	detailsPath: '/angular-v20-page/details',
	expectMainPage: (fragment) => expect(fragment.getByText('Angular 20 Counter', { exact: true })).toBeVisible(),
	// the fragment renders in the browser only, so its counter is interactive as soon as it shows
	expectReady: (fragment) => expect(fragment.locator('.counter')).toBeVisible(),
};

export function fragmentLocator(page: Page, fragmentId: string) {
	return page.locator(`web-fragment[fragment-id="${fragmentId}"]`);
}

/**
 * Asserts that the fragment is interactive: its counter's "+" button increments the counter.
 */
export async function expectInteractive(fragmentElement: Locator, fragment: Fragment) {
	await fragment.expectReady(fragmentElement);
	const counter = fragmentElement.locator('.counter');
	const value = counter.locator('span');
	await expect(value).toHaveText(String(fragment.initialCount));
	await counter.getByRole('button', { name: '+', exact: true }).click();
	await expect(value).toHaveText(String(fragment.initialCount + 1));
}

/**
 * Clicks "Toggle host", and asserts that the gateway serves the second instance by its own registration.
 */
export async function loadFetchedFragment(page: Page, fragment: Fragment) {
	const [response] = await Promise.all([
		page.waitForResponse((response) => response.request().headers()['x-web-fragment-id'] === fragment.fetchedId),
		page.getByRole('button', { name: 'Toggle host' }).click(),
	]);
	expect(await response.headerValue('x-web-fragment-id')).toBe(fragment.fetchedId);
	return fragmentLocator(page, fragment.fetchedId);
}

/**
 * Asserts that the HTML of a hard navigation already contains the fragment, pierced by the gateway.
 */
export async function expectPierced(page: Page, path: string, fragmentId: string) {
	const response = await page.request.get(path, {
		headers: { accept: 'text/html', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
	});
	expect(response.ok()).toBe(true);
	expect(await response.text()).toMatch(new RegExp(`<web-fragment-host[^>]*fragment-id="${fragmentId}"`));
}

/**
 * Marks the current document, so a test can check later that a navigation didn't reload the page.
 */
export async function markDocument(page: Page) {
	await page.evaluate(() => ((window as any).__samplesTestMark = true));
}

export async function expectSameDocument(page: Page) {
	expect(await page.evaluate(() => (window as any).__samplesTestMark)).toBe(true);
}

/**
 * Fails each test that has uncaught exceptions in the page.
 */
export function failOnPageErrors() {
	const errors: string[] = [];
	test.beforeEach(({ page }) => {
		errors.length = 0;
		page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
	});
	test.afterEach(() => {
		expect(errors, 'uncaught exceptions in the page').toEqual([]);
	});
}

/**
 * Asserts that the home page's party button, a small fragment deployed on another origin, throws confetti when clicked.
 *
 * The tests serve a local stand-in for the fragment (party-button/server.mjs), so they don't depend on its deployment.
 */
export async function expectPartyButton(page: Page) {
	const partyButton = fragmentLocator(page, 'dev.web-fragments.demos.fragments.party-button');
	const button = partyButton.getByRole('button', { name: /Let's party/ });
	await expect(button).toBeVisible();
	// The host embeds the local stand-in, not the deployed fragment
	await expect(partyButton.locator('script[src$="/party.js"]')).toHaveCount(1);
	// The fragment's script adds the click listener on DOMContentLoaded, so wait until its document has loaded
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					document.querySelector<HTMLIFrameElement>('iframe[name="wf:dev.web-fragments.demos.fragments.party-button"]')
						?.contentDocument?.readyState,
			),
		)
		.toBe('complete');

	await button.click();
	// The fragment draws on a full-page canvas that it adds to its body
	await expect(partyButton.locator('canvas')).toBeAttached();
}
