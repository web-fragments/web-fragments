import { test, expect, type Frame, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';
import { openEventSource, openSocket } from './requests';

beforeEach(failOnBrowserErrors);

// The host and both fragments use the same urls, such as /updates, and each has its own server. The servers answer with
// their name, see server.ts.

async function openPage(page: Page) {
	await page.goto('/request-tagging-path/');
	const context = async (fragmentId: string): Promise<Frame> => {
		const fragment = page.locator(`web-fragment[fragment-id="${fragmentId}"]`);
		await expect(fragment.locator('h2').first()).toBeVisible();
		return getFragmentContext(fragment);
	};
	return {
		host: page.mainFrame(),
		path: await context('request-tagging-path'),
		query: await context('request-tagging-query'),
	};
}

test('a socket opened while the fragment loads', async ({ page }) => {
	await page.goto('/request-tagging-path/');
	for (const fragmentId of ['request-tagging-path', 'request-tagging-query']) {
		await expect(page.locator(`web-fragment[fragment-id="${fragmentId}"] output`)).toHaveText(fragmentId);
	}
});

test('WebSocket', async ({ page }) => {
	const requested: string[] = [];
	page.on('websocket', (socket) => requested.push(socket.url().replace(/^ws:\/\/[^/]*/, '')));
	const { host, path, query } = await openPage(page);
	const { origin, host: pageHost } = new URL(page.url());

	await step('the same url reaches the server of whoever opened it', async () => {
		const url = '/updates?room=%20a&b';
		const seenUrl = origin.replace(/^http/, 'ws') + url;
		expect(await path.evaluate(openSocket, url)).toEqual({ name: 'request-tagging-path', url, seenUrl });
		expect(await query.evaluate(openSocket, url)).toEqual({ name: 'request-tagging-query', url, seenUrl });
		expect(await host.evaluate(openSocket, url)).toEqual({ name: 'host', url, seenUrl });
		// Firefox reports a socket a bit later than it opens it
		await expect
			.poll(() => requested)
			.toEqual(
				expect.arrayContaining([
					'/__wf/_/request/request-tagging-path/updates?room=%20a&b',
					'/updates?room=%20a&b&__wf-fragment-id=request-tagging-query',
					url,
				]),
			);
	});

	await step('absolute urls of the page are tagged', async () => {
		expect((await path.evaluate(openSocket, `ws://${pageHost}/updates`)).name).toBe('request-tagging-path');
		expect((await path.evaluate(openSocket, `${origin}/updates`)).name).toBe('request-tagging-path');
	});

	await step('urls of other origins are not', async () => {
		const otherServer = await (await page.request.get('/request-tagging-query-server')).text();
		expect((await path.evaluate(openSocket, `${otherServer}/updates`)).name).toBe('request-tagging-query');
	});

	await step('the constructor behaves like the native one', async () => {
		const behavior = await path.evaluate(() => {
			class Subclass extends WebSocket {
				own = true;
			}
			const errorOf = (callback: () => unknown) => {
				try {
					callback();
					return 'none';
				} catch (error) {
					return (error as Error).name;
				}
			};
			const socket = new Subclass('/updates');
			socket.onopen = () => socket.close();
			return {
				isSubclass: socket instanceof Subclass && socket instanceof WebSocket && socket.own,
				constructor: WebSocket.prototype.constructor === WebSocket,
				name: WebSocket.name,
				open: WebSocket.OPEN,
				noArguments: errorOf(() => new (WebSocket as unknown as new () => WebSocket)()),
				invalidUrl: errorOf(() => new WebSocket('http://[')),
				duplicateProtocols: errorOf(() => new WebSocket('/updates', ['a', 'a'])),
				withoutNew: errorOf(() => (WebSocket as unknown as (url: string) => void)('/updates')),
			};
		});
		expect(behavior).toEqual({
			isSubclass: true,
			constructor: true,
			name: 'WebSocket',
			open: 1,
			noArguments: 'TypeError',
			invalidUrl: 'SyntaxError',
			duplicateProtocols: 'SyntaxError',
			withoutNew: 'TypeError',
		});
	});
});

test('EventSource', async ({ page }) => {
	const { host, path, query } = await openPage(page);
	const { origin } = new URL(page.url());

	for (const [context, name] of [
		[path, 'request-tagging-path'],
		[query, 'request-tagging-query'],
		[host, 'host'],
	] as const) {
		expect(await context.evaluate(openEventSource, '/events?a')).toEqual({
			name,
			url: '/events?a',
			seenUrl: `${origin}/events?a`,
		});
		// browsers follow the redirects of an EventSource
		expect(await context.evaluate(openEventSource, '/events-moved')).toMatchObject({ name, url: '/events' });
	}
});

test('navigator.sendBeacon()', async ({ page }) => {
	const { host, path, query } = await openPage(page);
	const token = String(Math.random());

	for (const [context, name] of [
		[path, 'request-tagging-path'],
		[query, 'request-tagging-query'],
		[host, 'host'],
	] as const) {
		const body = `${name} ${token}`;
		expect(await context.evaluate((body) => navigator.sendBeacon('/log', body), body)).toBe(true);
		await expect
			.poll(async () => (await page.request.get(`/received-beacons?body=${encodeURIComponent(body)}`)).json())
			.toEqual([name]);
	}

	await step("the rest of the fragment's navigator is the host's", async () => {
		const result = await path.evaluate(() => {
			const { sendBeacon, javaEnabled } = navigator;
			return {
				userAgent: navigator.userAgent === window.parent.navigator.userAgent,
				isNavigator: navigator instanceof Navigator,
				stable: navigator.sendBeacon === sendBeacon && navigator.javaEnabled === javaEnabled,
				method: typeof navigator.javaEnabled(),
			};
		});
		expect(result).toEqual({ userAgent: true, isNavigator: true, stable: true, method: 'boolean' });
	});
});

test('a fragment can wrap navigator.sendBeacon()', async ({ page }) => {
	const { host, path, query } = await openPage(page);
	const token = String(Math.random());

	const wrapped = await path.evaluate(() => {
		const wrappedBodies: unknown[] = [];
		Object.assign(window, { wrappedBodies });
		// as analytics scripts do
		const original = navigator.sendBeacon.bind(navigator);
		const wrapper: Navigator['sendBeacon'] = (url, data) => {
			wrappedBodies.push(data);
			return original(url, data);
		};
		navigator.sendBeacon = wrapper;
		return navigator.sendBeacon === wrapper;
	});
	expect(wrapped).toBe(true);

	for (const [context, name] of [
		[path, 'request-tagging-path'],
		[query, 'request-tagging-query'],
		[host, 'host'],
	] as const) {
		const body = `${name} ${token}`;
		expect(await context.evaluate((body) => navigator.sendBeacon('/log', body), body)).toBe(true);
		await expect
			.poll(async () => (await page.request.get(`/received-beacons?body=${encodeURIComponent(body)}`)).json())
			.toEqual([name]);
	}
	// the wrapper stays in the fragment
	expect(await path.evaluate(() => (window as unknown as { wrappedBodies: string[] }).wrappedBodies)).toEqual([
		`request-tagging-path ${token}`,
	]);

	await step('functions that the fragment adds to its navigator stay as they are', async () => {
		const result = await path.evaluate(() => {
			const polyfill = Object.assign(() => {}, { isPolyfill: true });
			const navigator = window.navigator as Navigator & { wfTestPolyfill?: typeof polyfill };
			navigator.wfTestPolyfill = polyfill;
			const added = navigator.wfTestPolyfill;
			delete navigator.wfTestPolyfill;
			return { same: added === polyfill, isPolyfill: added.isPolyfill };
		});
		expect(result).toEqual({ same: true, isPolyfill: true });
	});

	const restored = await path.evaluate(() => {
		const wrapper = navigator.sendBeacon;
		const deleted = delete (navigator as Partial<Navigator>).sendBeacon;
		return deleted && navigator.sendBeacon !== wrapper && typeof navigator.sendBeacon === 'function';
	});
	expect(restored).toBe(true);
});

test("a fragment has no navigator.sendBeacon() if the browser doesn't", async ({ page }) => {
	await page.addInitScript(() => {
		// as with Firefox's beacon.enabled preference turned off
		delete (Navigator.prototype as Partial<Navigator>).sendBeacon;
	});
	const { path } = await openPage(page);
	expect(await path.evaluate(() => typeof navigator.sendBeacon)).toBe('undefined');
});
