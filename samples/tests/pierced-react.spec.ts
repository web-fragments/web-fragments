import { expect, test, type Page } from '@playwright/test';
import {
	expectInteractive,
	expectPartyButton,
	expectPierced,
	expectSameDocument,
	failOnPageErrors,
	fragmentLocator,
	markDocument,
	qwikV1,
	qwikV2,
	reactRouter,
	type Fragment,
} from './fragments';

// The pierced-react sample: a React single-page app whose gateway Worker pierces the fragments
// into hard navigations. Soft navigations between its pages load the fragments in the browser.

failOnPageErrors();

const fragments: Array<Fragment & { navLabel: string }> = [
	{ ...reactRouter, navLabel: 'React Router' },
	{ ...qwikV1, navLabel: 'Qwik' },
	{ ...qwikV2, navLabel: 'Qwik 2' },
];

function navLink(page: Page, name: string) {
	return page.getByRole('navigation', { name: 'Fragment navigation' }).getByRole('link', { name, exact: true });
}

test('the home page renders', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(navLink(page, 'Home')).toHaveAttribute('aria-current', 'page');
});

test('the party button on the home page throws confetti', async ({ page }) => {
	await page.goto('/');
	await expectPartyButton(page);
});

for (const fragment of fragments) {
	test.describe(`${fragment.navLabel} fragment`, () => {
		test('hard navigation pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.path, fragment.id);

			await page.goto(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(pierced);
			await expectInteractive(pierced, fragment);
		});

		test('hard navigation to a nested route pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.detailsPath, fragment.id);

			await page.goto(fragment.detailsPath);
			await fragment.expectDetailsPage(fragmentLocator(page, fragment.id));
		});

		test('soft navigation loads the fragment', async ({ page }) => {
			await page.goto('/');
			await markDocument(page);

			await navLink(page, fragment.navLabel).click();
			await expect(page).toHaveURL(fragment.path);
			const loaded = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(loaded);
			await expectInteractive(loaded, fragment);

			await page.goBack();
			await expect(page).toHaveURL('/');
			await expect(navLink(page, 'Home')).toHaveAttribute('aria-current', 'page');
			await expectSameDocument(page);
		});

		test('lazily loads a second instance of the fragment', async ({ page }) => {
			await page.goto(fragment.path);
			await fragment.expectMainPage(fragmentLocator(page, fragment.id));

			await page.getByRole('button', { name: 'Toggle host' }).click();
			const fetched = fragmentLocator(page, fragment.fetchedId);
			await fragment.expectMainPage(fetched);
			await expectInteractive(fetched, fragment);

			await page.getByRole('button', { name: 'Toggle host' }).click();
			await expect(fetched).toHaveCount(0);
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
