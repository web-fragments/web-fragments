import { test, expect } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

declare global {
	interface Window {
		messageCount: number;
		stopped?: boolean;
	}
}

beforeEach(failOnBrowserErrors);

// The matrix in ../script-execution tests which scripts run after window.stop(). This tests what it can't see: the
// fragment never finishes loading, like a page, and waiting for that must not keep the browser busy.
test('a fragment that stops its parser in an external script leaves the browser idle', async ({ page }) => {
	// reframed starts its tasks with messages
	await page.addInitScript(() => {
		window.messageCount = 0;
		const { postMessage } = MessagePort.prototype;
		MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
			window.messageCount++;
			return Reflect.apply(postMessage, this, args);
		};
	});
	await page.goto('/window-stop/');
	const fragment = page.locator('web-fragment');
	const context = await getFragmentContext(fragment);
	await expect.poll(() => context.evaluate(() => window.stopped)).toBe(true);

	const countMessages = () =>
		page.evaluate(async () => {
			const before = window.messageCount;
			await new Promise((resolve) => setTimeout(resolve, 300));
			return window.messageCount - before;
		});
	await expect.poll(countMessages).toBe(0);
	expect(await page.evaluate(() => window.messageCount), 'messages are counted').toBeGreaterThan(0);

	await expect(fragment.getByRole('heading')).toHaveText('window-stop fragment');
});
