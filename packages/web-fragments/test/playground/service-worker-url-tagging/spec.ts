import { test, expect, type Page } from '@playwright/test';
const { beforeEach, describe, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';
import { openEventSource, openSocket } from '../url-tagging/requests';

beforeEach(failOnBrowserErrors);

// The gateway runs in a Service Worker, which never sees WebSocket handshakes. The fragment's server is on another origin.
// Like service-worker-gateway, this covers both piercing modes itself, so it runs once, along with the pierced suite.
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
process.env.PIERCING !== 'false' &&
	describe('urlTagging with a Service Worker gateway', () => {
		const name = 'service-worker-url-tagging';

		for (const [tagging, piercing] of [
			['path', true],
			['path', false],
			['query', true],
		] as const) {
			test(`'${tagging}', piercing ${piercing ? 'on' : 'off'}`, async ({ page }) => {
				const requested: string[] = [];
				page.on('websocket', (socket) => requested.push(socket.url()));
				await page.goto(`/${name}/#tagging=${tagging}&piercing=${piercing}`);
				await expect.poll(() => isControlledByServiceWorker(page)).toBe(true);
				const { origin } = new URL(page.url());
				const server = await (await page.request.get(`/${name}-server`)).text();
				const fragmentElement = page.locator(`web-fragment[fragment-id="${name}"]`);

				await step('a socket opened while the fragment loads reaches its server', async () => {
					await expect(fragmentElement.locator('output')).toHaveText(name);
				});
				const fragment = await getFragmentContext(fragmentElement);

				await step("WebSockets connect to the fragment's server directly", async () => {
					const ws = (url: string) => url.replace(/^http/, 'ws');
					for (const url of ['/updates?room=%20a&b', `/__wf/${name}/updates`]) {
						expect(await fragment.evaluate(openSocket, url)).toEqual({ name, url, seenUrl: ws(origin) + url });
						// Firefox reports a socket a bit later than it opens it
						await expect.poll(() => requested).toContain(ws(server) + url);
					}
					expect(await page.evaluate(openSocket, '/updates')).toMatchObject({ name: 'host' });
				});

				await step('EventSource goes through the Service Worker, also when it is redirected', async () => {
					const seenUrl = `${origin}/events?a`;
					expect(await fragment.evaluate(openEventSource, '/events?a')).toEqual({ name, url: '/events?a', seenUrl });
					expect(await fragment.evaluate(openEventSource, '/events-moved')).toMatchObject({ name, url: '/events' });
				});

				await step('several EventSources can use the same url at once', async () => {
					const names = await fragment.evaluate(async () => {
						const sources = [new EventSource('/events?same'), new EventSource('/events?same')];
						const messages = sources.map(
							(source) =>
								new Promise<string>((resolve) => (source.onmessage = ({ data }) => resolve(JSON.parse(data).name))),
						);
						const names = await Promise.all(messages);
						for (const source of sources) source.close();
						return names;
					});
					expect(names).toEqual([name, name]);
				});

				await step("the fragment's directory also works with an id that isn't encoded", async () => {
					const url = `/__wf/${name.replace('-', '%2D')}/updates`;
					const answer = await fragment.evaluate(openSocket, url);
					expect(answer.name).toBe(name);
					// WebKit requests the url with '-' instead of '%2D'
					expect(decodeURIComponent(answer.url)).toBe(decodeURIComponent(url));
				});

				await step('beacons go through the Service Worker', async () => {
					const body = `${tagging} ${piercing} ${Math.random()}`;
					expect(await fragment.evaluate((body) => navigator.sendBeacon('/log', body), body)).toBe(true);
					await expect
						.poll(async () => (await page.request.get(`/received-beacons?body=${encodeURIComponent(body)}`)).json())
						.toEqual([name]);
				});
			});
		}
	});

/** The page reloads once its Service Worker is ready, which can destroy its context while this runs. */
function isControlledByServiceWorker(page: Page): Promise<boolean> {
	return page.evaluate(() => !!navigator.serviceWorker.controller).catch(() => false);
}
