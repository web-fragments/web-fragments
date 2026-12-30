import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('a nested iframe that streams in after the scripts of the fragment have run loads', async ({
	page,
	browserName,
}) => {
	test.skip(
		browserName === 'webkit' && process.env.PIERCING !== 'false',
		"WebKit doesn't start Web Fragments while a page streams in, so the iframe can't be late",
	);
	const id = crypto.randomUUID();
	await page.goto(`/streamed-nested-iframe/?${id}`, { waitUntil: 'commit' });
	const fragment = page.locator('web-fragment');

	await expect(fragment.locator('#script-ran')).toBeChecked();
	await expect(fragment.locator('#late')).toHaveCount(0);

	await page.request.get(`/streamed-nested-iframe/continue?${id}`);

	await expect(fragment.locator('#message')).toHaveText('streamed iframe');
	await expect(fragment.locator('#late')).toHaveAttribute('src', '/streamed-nested-iframe/child.html');
	await expect(fragment.locator('#late')).not.toHaveAttribute('data-inert-src');
});
