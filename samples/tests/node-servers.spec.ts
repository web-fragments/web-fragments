import { expect, test } from '@playwright/test';
import {
	expectInteractive,
	expectPartyButton,
	expectPierced,
	expectSameDocument,
	failOnPageErrors,
	fragmentLocator,
	markDocument,
	qwikV1,
	reactRouter,
	type Fragment,
} from './fragments';

// The node-servers sample: an Express or Connect server whose gateway pierces the fragments into its pages.
// Its pages are separate HTML documents, so every navigation between them is a hard navigation.

failOnPageErrors();

const fragments: Array<Fragment & { navLabel: string }> = [
	{ ...reactRouter, navLabel: 'React Router' },
	{ ...qwikV1, navLabel: 'Qwik' },
];

test('the home page renders', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('the party button on the home page throws confetti', async ({ page }) => {
	await page.goto('/');
	await expectPartyButton(page);
});

for (const fragment of fragments) {
	test.describe(`${fragment.navLabel} fragment`, () => {
		test('hard navigation pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.path, fragment.id);

			await page.goto('/');
			await page.locator('.nav-links').getByRole('link', { name: fragment.navLabel, exact: true }).click();
			await expect(page).toHaveURL(fragment.path);
			const pierced = fragmentLocator(page, fragment.id);
			await fragment.expectMainPage(pierced);
			await expectInteractive(pierced, fragment);
		});

		test('hard navigation to a nested route pierces the fragment', async ({ page }) => {
			await expectPierced(page, fragment.detailsPath, fragment.id);

			await page.goto(fragment.detailsPath);
			await fragment.expectDetailsPage(fragmentLocator(page, fragment.id));
		});

		test('lazily loads a second instance of the fragment', async ({ page }) => {
			await page.goto(fragment.path);
			await fragment.expectMainPage(fragmentLocator(page, fragment.id));

			await page.getByRole('button', { name: 'Toggle host' }).click();
			const fetched = fragmentLocator(page, fragment.fetchedId);
			await fragment.expectMainPage(fetched);
			await expectInteractive(fetched, fragment);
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
	});
}
