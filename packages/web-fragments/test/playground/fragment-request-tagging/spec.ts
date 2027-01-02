import { test, expect, Frame, Locator } from '@playwright/test';
const { beforeEach, describe } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// The fragment endpoint at this path responds with the request headers it received, as JSON.
const ECHO_PATH = '/fragment-request-tagging/echo';
const THIRD_PARTY_URL = 'https://third-party.test/api';

describe('fragment request tagging', () => {
	let fragment: Locator;
	let fragmentContext: Frame;

	beforeEach(async ({ page }) => {
		await page.goto('/fragment-request-tagging/');
		fragment = page.locator('web-fragment[fragment-id="test.fragment-request-tagging"]');
		await expect(fragment.locator('h2')).toHaveText('fragment-request-tagging fragment');
		fragmentContext = await getFragmentContext(fragment);
	});

	test('tags same-origin fetch() calls with X-Web-Fragment-Id', async () => {
		const headers = await fragmentContext.evaluate(async (path) => (await fetch(path)).json(), ECHO_PATH);

		expect(headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');
	});

	// specs/request-routing.md: a request belongs to the fragment that made it, whatever its path
	// the app shell's requests for the same url aren't the fragment's: test/gateway/routes.spec.ts
	test("sends the fragment's calls to a path outside its routes to the fragment", async () => {
		const fromFragment = await fragmentContext.evaluate(async () => {
			const response = await fetch('/api/echo', { method: 'POST', body: 'item' });
			return { status: response.status, headers: await response.json() };
		});
		expect(fromFragment.status).toBe(200);
		expect(fromFragment.headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');
	});

	test('keeps the headers of a Request object and of the init object', async () => {
		const headers = await fragmentContext.evaluate(async (path) => {
			const request = new Request(path, { headers: { 'X-From-Request': 'request' } });
			return (await fetch(request, { headers: { 'X-From-Init': 'init' } })).json();
		}, ECHO_PATH);

		// like fetch() itself, the init headers replace the request's headers
		expect(headers['x-from-init']).toBe('init');
		expect(headers['x-from-request']).toBeUndefined();
		expect(headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');

		const requestHeaders = await fragmentContext.evaluate(async (path) => {
			const request = new Request(path, { method: 'POST', body: 'hi', headers: { 'X-From-Request': 'request' } });
			return (await fetch(request)).json();
		}, ECHO_PATH);

		expect(requestHeaders['x-from-request']).toBe('request');
		expect(requestHeaders['x-web-fragment-id']).toBe('test.fragment-request-tagging');
	});

	test('replaces an X-Web-Fragment-Id header that the fragment set itself', async () => {
		const headers = await fragmentContext.evaluate(
			async (path) => (await fetch(path, { headers: { 'X-Web-Fragment-Id': 'custom' } })).json(),
			ECHO_PATH,
		);

		expect(headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');
	});

	test('tags same-origin XMLHttpRequest calls with X-Web-Fragment-Id', async () => {
		const headers = await fragmentContext.evaluate(
			(path) =>
				new Promise<Record<string, string>>((resolve, reject) => {
					const xhr = new XMLHttpRequest();
					xhr.open('GET', path);
					xhr.setRequestHeader('X-Custom', 'custom');
					xhr.onload = () => resolve(JSON.parse(xhr.responseText));
					xhr.onerror = reject;
					xhr.send();
				}),
			ECHO_PATH,
		);

		expect(headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');
		expect(headers['x-custom']).toBe('custom');
	});

	test('replaces an X-Web-Fragment-Id header that the fragment set itself on an XMLHttpRequest', async () => {
		const headers = await fragmentContext.evaluate(
			(path) =>
				new Promise<Record<string, string>>((resolve, reject) => {
					const xhr = new XMLHttpRequest();
					xhr.open('GET', path);
					xhr.setRequestHeader('X-Web-Fragment-Id', 'custom');
					xhr.onload = () => resolve(JSON.parse(xhr.responseText));
					xhr.onerror = reject;
					xhr.send();
				}),
			ECHO_PATH,
		);

		expect(headers['x-web-fragment-id']).toBe('test.fragment-request-tagging');
	});

	test("doesn't tag cross-origin calls, so they need no CORS preflight", async ({ page }) => {
		const thirdPartyRequests: { method: string; headers: Record<string, string> }[] = [];
		await page.route(`${THIRD_PARTY_URL}*`, async (route) => {
			const request = route.request();
			thirdPartyRequests.push({ method: request.method(), headers: request.headers() });
			await route.fulfill({
				status: 200,
				headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
				body: '{"ok":true}',
			});
		});

		const results = await fragmentContext.evaluate(async (url) => {
			const fetchResult = await (await fetch(url)).json();
			const xhrResult = await new Promise((resolve, reject) => {
				const xhr = new XMLHttpRequest();
				xhr.open('GET', `${url}?xhr`);
				xhr.onload = () => resolve(JSON.parse(xhr.responseText));
				xhr.onerror = reject;
				xhr.send();
			});
			return [fetchResult, xhrResult];
		}, THIRD_PARTY_URL);

		expect(results).toEqual([{ ok: true }, { ok: true }]);
		expect(thirdPartyRequests.map(({ method }) => method)).toEqual(['GET', 'GET']);
		for (const { headers } of thirdPartyRequests) {
			expect(headers['x-web-fragment-id']).toBeUndefined();
		}
	});

	test('a same-origin fetch() that redirects to another origin still works', async () => {
		// /fragment-request-tagging/download redirects to a file host on another origin, which allows simple CORS
		// requests but rejects CORS preflight requests, as many file hosts do. The tagged request fails there, so
		// reframed sends it again without the header.
		const body = await fragmentContext.evaluate(async () => (await fetch('/fragment-request-tagging/download')).text());

		expect(body).toBe('file contents');
	});

	test('keeps the referrer and the referrer policy of a fetch() call', async () => {
		const referrers = await fragmentContext.evaluate(async (path) => {
			const getReferrer = async (init: RequestInit) => (await (await fetch(path, init)).json()).referer;
			return {
				noReferrer: await getReferrer({ referrerPolicy: 'no-referrer' }),
				custom: await getReferrer({ referrer: '/custom-referrer', referrerPolicy: 'unsafe-url' }),
			};
		}, ECHO_PATH);

		expect(referrers.noReferrer).toBeUndefined();
		expect(referrers.custom).toMatch(/\/custom-referrer$/);
	});

	test('keeps keepalive, so a fetch() sent as the page goes away still gets through', async ({ page }) => {
		// keepalive isn't visible to the server, but the browser rejects a keepalive request with a body over 64 KiB,
		// so a fragment's fetch() must get the same result as the same fetch() in the host page
		const sendKeepaliveRequests = async (url: string) => {
			const results = [];
			for (const size of [16, 128 * 1024]) {
				try {
					await fetch(url, { method: 'POST', body: 'x'.repeat(size), keepalive: true });
					results.push(`${size}: sent`);
				} catch (error) {
					results.push(`${size}: ${(error as Error).name}`);
				}
			}
			return results;
		};
		const script = `(${sendKeepaliveRequests.toString()})`;
		const inHost = await page.evaluate(`${script}('${ECHO_PATH}')`);
		const inFragment = await fragmentContext.evaluate(`${script}('${ECHO_PATH}')`);

		expect(inHost).toEqual(['16: sent', `${128 * 1024}: TypeError`]);
		expect(inFragment).toEqual(inHost);
	});
});
