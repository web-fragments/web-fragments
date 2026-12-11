import { expect, test, type Locator, type Page } from '@playwright/test';
import {
	angularV20,
	angularV21,
	expectPierced,
	expectSameDocument,
	failOnPageErrors,
	fragmentLocator,
	markDocument,
	type Fragment,
} from './fragments';

// The angular sample: an Angular app, rendered on the server and hydrated, whose Express server runs the gateway.
// It embeds two other Angular apps as fragments, each on an older Angular version than the host.
// Hard navigations get the fragments pierced into the host's server-rendered HTML; soft navigations load them in the browser.

failOnPageErrors();

// Zone.js in a fragment doesn't see the events of the fragment's DOM, which lives in the host's document,
// so Angular doesn't update the fragment's view after its event handlers run.
const zoneJsIssue = 'https://github.com/web-fragments/web-fragments/issues/272';

// Events in a fragment that uses incremental hydration reach the event dispatchers of both the fragment's and the host's
// Angular. Both patch `stopPropagation` on the same event, and the second one throws.
const eventDispatchIssue = 'https://github.com/web-fragments/web-fragments/issues/400';

type AngularFragment = Fragment & {
	navLabel: string;
	/** The fragment is rendered on the server, and Angular hydrates that DOM in the browser */
	hydrates: boolean;
	/** Why clicking the fragment's buttons doesn't update its view yet, a link to the issue */
	clicksKnownIssue?: string;
	/** Why the fragment's listeners on the document don't update its view yet, a link to the issue */
	documentListenersKnownIssue?: string;
	/** Why clicks in the fragment make the host's Angular log errors, a link to the issue */
	hostErrorsKnownIssue?: string;
};

const fragments: AngularFragment[] = [
	{
		...angularV21,
		navLabel: 'Angular 21',
		hydrates: true,
		clicksKnownIssue: zoneJsIssue,
		documentListenersKnownIssue: zoneJsIssue,
		hostErrorsKnownIssue: eventDispatchIssue,
	},
	{
		...angularV20,
		navLabel: 'Angular 20',
		hydrates: false,
		clicksKnownIssue: zoneJsIssue,
		documentListenersKnownIssue: zoneJsIssue,
	},
];

function navLink(page: Page, name: string) {
	return page.getByRole('navigation', { name: 'Fragment navigation' }).getByRole('link', { name, exact: true });
}

/**
 * Asserts that clicking the fragment's "+" button updates its counter.
 */
async function expectClicksUpdateTheView(fragmentElement: Locator, fragment: Fragment) {
	await fragment.expectReady(fragmentElement);
	const value = fragmentElement.locator('.counter span');
	await expect(value).toHaveText(String(fragment.initialCount));
	await fragmentElement.locator('.counter').getByRole('button', { name: '+', exact: true }).click();
	await expect(value).toHaveText(String(fragment.initialCount + 1));
}

test('the home page renders', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(navLink(page, 'Home')).toHaveAttribute('aria-current', 'page');
});

for (const fragment of fragments) {
	test.describe(`${fragment.navLabel} fragment`, () => {
		test('hard navigation pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.path, fragment.id);

			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(pierced);
			await fragment.expectReady(pierced);
			// one reframed iframe, for the one fragment on the page: the host's hydration didn't make it load twice
			await expect(page.locator('iframe')).toHaveCount(1);
		});

		test('hard navigation to a nested route pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.detailsPath, fragment.id);

			await page.goto(fragment.detailsPath);
			await fragment.expectDetailsPage(fragmentLocator(page, fragment.id));
		});

		if (fragment.hydrates) {
			test('the pierced fragment hydrates its server-rendered DOM', async ({ page }) => {
				// hold back the fragment's scripts until the test has marked the server-rendered DOM
				let releaseScripts!: () => void;
				const scriptsReleased = new Promise<void>((resolve) => (releaseScripts = resolve));
				await page.route(`**/__wf/dev.web-fragments.samples.${fragment.id}/*.js`, async (route) => {
					await scriptsReleased;
					await route.continue();
				});

				await page.goto(fragment.path);
				const pierced = fragmentLocator(page, fragment.id);
				const heading = pierced.getByRole('heading', { level: 3 });
				await fragment.expectMainPage(pierced);
				await heading.evaluate((element) => ((element as any).__serverRendered = true));

				releaseScripts();
				await fragment.expectReady(pierced);
				// Angular reused the server-rendered element instead of rendering the page again
				expect(await heading.evaluate((element) => (element as any).__serverRendered)).toBe(true);
			});
		}

		test('clicks in the pierced fragment update its view', async ({ page }) => {
			test.fixme(!!fragment.clicksKnownIssue, fragment.clicksKnownIssue);
			await page.goto(fragment.path);
			await expectClicksUpdateTheView(fragmentLocator(page, fragment.id), fragment);
		});

		test("the fragment's listeners on the document update its view", async ({ page }) => {
			test.fixme(!!fragment.documentListenersKnownIssue, fragment.documentListenersKnownIssue);
			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectReady(pierced);
			const value = pierced.locator('.counter span');
			await expect(value).toHaveText(String(fragment.initialCount));

			// the counter's @HostListener('document:keydown') listens on the host page's document
			await page.keyboard.press('+');
			await expect(value).toHaveText(String(fragment.initialCount + 1));
		});

		test('a @defer (on viewport) block loads its chunk once visible', async ({ page }) => {
			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectReady(pierced);
			await expect(pierced.getByRole('heading', { name: 'Deferred counter (on viewport)' })).toBeVisible();
		});

		test('clicks in a @defer block update its view', async ({ page }) => {
			test.fixme(!!fragment.clicksKnownIssue, fragment.clicksKnownIssue);
			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectReady(pierced);
			const viewportCounter = pierced
				.getByRole('heading', { name: 'Deferred counter (on viewport)' })
				.locator('xpath=following-sibling::div[1]');
			await expect(viewportCounter.locator('span')).toHaveText('0');
			await viewportCounter.getByRole('button', { name: '+', exact: true }).click();
			await expect(viewportCounter.locator('span')).toHaveText('1');
		});

		if (fragment.hydrates) {
			test('a @defer (hydrate on interaction) block hydrates and replays the click that triggered it', async ({
				page,
			}) => {
				test.fixme(!!fragment.clicksKnownIssue, fragment.clicksKnownIssue);
				await page.goto(fragment.path);
				const pierced = fragmentLocator(page, fragment.id);
				await fragment.expectReady(pierced);
				// wait for the other @defer block, so that the next chunk the fragment loads is this block's
				await expect(pierced.getByRole('heading', { name: 'Deferred counter (on viewport)' })).toBeVisible();

				// the server rendered the block's content, but its code isn't loaded until it's used
				const heading = pierced.getByRole('heading', { name: 'Deferred counter (hydrate on interaction)' });
				await expect(heading).toBeVisible();
				await heading.evaluate((element) => ((element as any).__serverRendered = true));
				const counter = heading.locator('xpath=following-sibling::div[1]');
				await expect(counter.locator('span')).toHaveText('0');

				const chunk = page.waitForRequest(new RegExp(`/__wf/dev\\.web-fragments\\.samples\\.${fragment.id}/.+\\.js`));
				await counter.getByRole('button', { name: '+', exact: true }).click();
				await chunk;
				// Angular replayed the click on the hydrated block, which kept its server-rendered DOM
				await expect(counter.locator('span')).toHaveText('1');
				expect(await heading.evaluate((element) => (element as any).__serverRendered)).toBe(true);
			});
		} else {
			test('a @defer (on interaction) block loads its chunk when clicked', async ({ page }) => {
				await page.goto(fragment.path);
				const pierced = fragmentLocator(page, fragment.id);
				await fragment.expectReady(pierced);
				// wait for the other @defer block, so that the next chunk the fragment loads is this block's
				await expect(pierced.getByRole('heading', { name: 'Deferred counter (on viewport)' })).toBeVisible();

				const chunk = page.waitForRequest(new RegExp(`/__wf/dev\\.web-fragments\\.samples\\.${fragment.id}/.+\\.js`));
				await pierced.getByRole('button', { name: 'Load the deferred counter' }).click();
				await chunk;
				await expect(pierced.getByRole('heading', { name: 'Deferred counter (on interaction)' })).toBeVisible();
			});
		}

		test('clicks in the fragment log no errors', async ({ page }) => {
			test.fixme(!!fragment.hostErrorsKnownIssue, fragment.hostErrorsKnownIssue);
			const errors: string[] = [];
			page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectReady(pierced);

			await pierced.locator('.counter').getByRole('button', { name: '+', exact: true }).click();
			await pierced.getByRole('link', { name: fragment.detailsLink }).click();
			await fragment.expectDetailsPage(pierced);
			expect(errors).toEqual([]);
		});

		test('the host stays interactive next to the fragment', async ({ page }) => {
			await page.goto(fragment.path);
			await fragment.expectReady(fragmentLocator(page, fragment.id));

			const hostCounter = page.getByRole('button', { name: /^host count is/ });
			await expect(hostCounter).toHaveText('host count is 0');
			await hostCounter.click();
			await expect(hostCounter).toHaveText('host count is 1');
		});

		test('soft navigation loads the fragment', async ({ page }) => {
			await page.goto('/');
			await markDocument(page);

			await navLink(page, fragment.navLabel).click();
			await expect(page).toHaveURL(fragment.path);
			const loaded = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(loaded);
			await fragment.expectReady(loaded);

			await page.goBack();
			await expect(page).toHaveURL('/');
			await expect(navLink(page, 'Home')).toHaveAttribute('aria-current', 'page');
			await expectSameDocument(page);
		});

		test('clicks in a fragment loaded by a soft navigation update its view', async ({ page }) => {
			test.fixme(!!fragment.clicksKnownIssue, fragment.clicksKnownIssue);
			await page.goto('/');
			await navLink(page, fragment.navLabel).click();
			await expectClicksUpdateTheView(fragmentLocator(page, fragment.id), fragment);
		});

		test('lazily loads a second instance of the fragment', async ({ page }) => {
			await page.goto(fragment.path);
			await fragment.expectMainPage(fragmentLocator(page, fragment.id));

			await page.getByRole('button', { name: 'Toggle host' }).click();
			const fetched = fragmentLocator(page, fragment.fetchedId);
			await fragment.expectMainPage(fetched);
			await fragment.expectReady(fetched);

			await page.getByRole('button', { name: 'Toggle host' }).click();
			await expect(fetched).toHaveCount(0);
		});

		test('clicks in a lazily loaded instance of the fragment update its view', async ({ page }) => {
			test.fixme(!!fragment.clicksKnownIssue, fragment.clicksKnownIssue);
			await page.goto(fragment.path);
			await page.getByRole('button', { name: 'Toggle host' }).click();
			await expectClicksUpdateTheView(fragmentLocator(page, fragment.fetchedId), fragment);
		});

		test('navigates inside the pierced fragment', async ({ page }) => {
			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(pierced);
			await fragment.expectReady(pierced);
			await markDocument(page);

			await pierced.getByRole('link', { name: fragment.detailsLink }).click();
			await expect(page).toHaveURL(fragment.detailsPath);
			await fragment.expectDetailsPage(pierced);

			await page.goBack();
			await expect(page).toHaveURL(fragment.path);
			await fragment.expectMainPage(pierced);
			await expectSameDocument(page);
		});

		test('navigates inside a fragment loaded by a soft navigation', async ({ page }) => {
			await page.goto('/');
			await markDocument(page);
			await navLink(page, fragment.navLabel).click();
			const loaded = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(loaded);
			await fragment.expectReady(loaded);

			await loaded.getByRole('link', { name: fragment.detailsLink }).click();
			await expect(page).toHaveURL(fragment.detailsPath);
			await fragment.expectDetailsPage(loaded);
			await expectSameDocument(page);
		});
	});
}
