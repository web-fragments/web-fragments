import { test } from '@playwright/test';
import { expectInteractive, expectPierced, failOnPageErrors, fragmentLocator, reactRouter } from './fragments';

failOnPageErrors();

test('Netlify pierces the React Router fragment and serves its scripts', async ({ page }) => {
	await expectPierced(page, reactRouter.path, reactRouter.id);
	await page.goto('/');
	const fragment = fragmentLocator(page, reactRouter.id);
	await reactRouter.expectMainPage(fragment);
	await expectInteractive(fragment, reactRouter);
});

test('Netlify serves the shell on a nested fragment route', async ({ page }) => {
	await expectPierced(page, reactRouter.detailsPath, reactRouter.id);
	await page.goto(reactRouter.detailsPath);
	await reactRouter.expectDetailsPage(fragmentLocator(page, reactRouter.id));
});
