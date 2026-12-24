import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { addStreamedFragment, failOnBrowserErrors, getFragmentContext, holdRequests } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('reframed: a fragment keeps loading after scripts that remove themselves', async ({ page }) => {
	await page.goto('/reframed-self-removing-scripts/');
	const fragment = page.locator('web-fragment[fragment-id="test.reframed-self-removing-scripts"]');

	await step('the html after the scripts is rendered', async () => {
		await expect(fragment.getByRole('heading')).toHaveText('reframed-self-removing-scripts fragment');
		await expect(fragment.locator('#last-element')).toBeVisible();
	});

	await step('all scripts run, and the fragment finishes loading', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		const executionOrder = () => fragmentContext.evaluate(() => window.executionOrder);
		await expect.poll(executionOrder).toHaveLength(5);

		expect(await executionOrder()).toEqual([
			'first script',
			'second script',
			'inline script',
			'DOMContentLoaded',
			'load',
		]);
	});

	await step('the scripts are gone', async () => {
		await expect(fragment.locator('body script, wf-body script')).toHaveCount(0);
	});
});

test('streaming: an inline script at the end of a chunk runs after a script that removes itself, without waiting for the next chunk', async ({
	page,
}) => {
	const { fragment, response } = await addStreamedFragment(page, '/reframed-self-removing-scripts/');

	await response.write(`
		<script>window.executionOrder = [];</script>
		<script src="/reframed-self-removing-scripts/first.js"></script>
		<script>executionOrder.push('inline script');</script>`);

	const fragmentContext = await getFragmentContext(fragment);
	await expect
		.poll(() => fragmentContext.evaluate(() => window.executionOrder))
		.toEqual(['first script', 'inline script']);

	await response.write('<p id="last-element">The last element of the fragment.</p>');
	await response.close();
	await expect(fragment.locator('#last-element')).toBeVisible();
});

test('streaming: an async script that removes itself does not delay the scripts after it', async ({ page }) => {
	const blockingScript = await holdRequests(page, '**/reframed-self-removing-scripts/blocking.js', {
		contentType: 'text/javascript',
		body: `executionOrder.push('blocking script');`,
	});
	const { fragment, response } = await addStreamedFragment(page, '/reframed-self-removing-scripts/');

	await response.write(`
		<script>window.executionOrder = [];</script>
		<script async src="/reframed-self-removing-scripts/first.js"></script>
		<script src="/reframed-self-removing-scripts/blocking.js"></script>
		<script>executionOrder.push('inline script');</script>`);

	const fragmentContext = await getFragmentContext(fragment);
	const executionOrder = () => fragmentContext.evaluate(() => window.executionOrder);

	await step('the async script removes itself while the stream waits for the blocking script', async () => {
		await expect.poll(executionOrder).toEqual(['first script']);
		await expect(fragment.locator('script[async]')).toHaveCount(0);
	});

	await step('the inline script runs right after the blocking script, before the next chunk', async () => {
		blockingScript.release();
		await expect.poll(executionOrder).toEqual(['first script', 'blocking script', 'inline script']);
	});

	await response.close();
});

test('streaming: a fragment whose response fails does not continue after the script it was waiting for', async ({
	page,
}) => {
	const script = await holdRequests(page, '**/reframed-self-removing-scripts/first.js');
	const { fragment, response } = await addStreamedFragment(page, '/reframed-self-removing-scripts/');

	await response.write(`
		<script>window.executionOrder = [];</script>
		<p id="before">before the script</p>
		<script src="/reframed-self-removing-scripts/first.js"></script>
		<p id="after">after the script</p>`);
	await expect(fragment.locator('#before')).toBeVisible();

	const waitingFor = fragment.locator('script[src]');
	const scriptLoaded = await waitingFor.evaluateHandle((script) => {
		const loaded = new Promise((resolve) => script.addEventListener('load', () => setTimeout(resolve)));
		return { loaded };
	});

	await step('the stream is aborted while it waits for the script', async () => {
		const failed = await fragment.evaluateHandle((element) => ({
			error: new Promise((resolve) => element.addEventListener('error', () => resolve(true), { once: true })),
		}));
		await response.fail();
		expect(await failed.evaluate(({ error }) => error)).toBe(true);
	});

	await step('the script still loads, but the html after it is not rendered', async () => {
		script.release();
		await scriptLoaded.evaluate(({ loaded }) => loaded);

		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate(() => window.executionOrder)).toEqual(['first script']);
		await expect(fragment.locator('#before')).toBeVisible();
		await expect(fragment.locator('#after')).toHaveCount(0);
	});
});

declare global {
	interface Window {
		executionOrder: string[];
	}
}
