import { test, expect, type Frame, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// The host and both fragments use the same urls, such as /updates, and each has its own server. The servers answer with
// their name, see server.ts.

type Answer = { name: string; url: string; seenUrl: string };

/** Runs in the page or a fragment: opens a WebSocket and returns the first message. */
const openSocket = (url: string) =>
	new Promise<Answer>((resolve, reject) => {
		const socket = new WebSocket(url);
		socket.onerror = () => reject(new Error('the socket failed'));
		socket.onmessage = ({ data }) => {
			resolve({ ...JSON.parse(data), seenUrl: socket.url });
			socket.close();
		};
	});

const openEventSource = (url: string) =>
	new Promise<Answer>((resolve, reject) => {
		const source = new EventSource(url);
		source.onerror = () => reject(new Error('the event source failed'));
		source.onmessage = ({ data }) => {
			resolve({ ...JSON.parse(data), seenUrl: source.url });
			source.close();
		};
	});

async function openPage(page: Page) {
	await page.goto('/url-tagging/');
	const context = async (fragmentId: string): Promise<Frame> => {
		const fragment = page.locator(`web-fragment[fragment-id="${fragmentId}"]`);
		await expect(fragment.locator('h2').first()).toBeVisible();
		return getFragmentContext(fragment);
	};
	return {
		host: page.mainFrame(),
		path: await context('url-tagging'),
		query: await context('url-tagging-query'),
		untagged: await context('fragment-creation'),
	};
}

test('a socket opened while the fragment loads', async ({ page }) => {
	await page.goto('/url-tagging/');
	for (const fragmentId of ['url-tagging', 'url-tagging-query']) {
		await expect(page.locator(`web-fragment[fragment-id="${fragmentId}"] output`)).toHaveText(fragmentId);
	}
});

test('WebSocket', async ({ page }) => {
	const requested: string[] = [];
	page.on('websocket', (socket) => requested.push(socket.url().replace(/^ws:\/\/[^/]*/, '')));
	const { host, path, query, untagged } = await openPage(page);
	const { origin, port } = new URL(page.url());

	await step('the same url reaches the server of whoever opened it', async () => {
		const url = '/updates?room=%20a&b';
		const seenUrl = origin.replace(/^http/, 'ws') + url;
		expect(await path.evaluate(openSocket, url)).toEqual({ name: 'url-tagging', url, seenUrl });
		expect(await query.evaluate(openSocket, url)).toEqual({ name: 'url-tagging-query', url, seenUrl });
		expect(await host.evaluate(openSocket, url)).toEqual({ name: 'host', url, seenUrl });
		expect(await untagged.evaluate(openSocket, url)).toEqual({ name: 'host', url, seenUrl });
		expect(requested).toEqual(
			expect.arrayContaining([
				'/__wf/_/ws/url-tagging/updates?room=%20a&b',
				'/updates?room=%20a&b&__wf-fragment-id=url-tagging-query',
				url,
			]),
		);
	});

	await step('absolute urls of the page are tagged', async () => {
		expect((await path.evaluate(openSocket, `ws://localhost:${port}/updates`)).name).toBe('url-tagging');
		expect((await path.evaluate(openSocket, `${origin}/updates`)).name).toBe('url-tagging');
	});

	await step('urls of other origins are not', async () => {
		const otherServer = await (await page.request.get('/url-tagging-query-server')).text();
		expect((await path.evaluate(openSocket, `${otherServer}/updates`)).name).toBe('url-tagging-query');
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
		[path, 'url-tagging'],
		[query, 'url-tagging-query'],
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
		[path, 'url-tagging'],
		[query, 'url-tagging-query'],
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
