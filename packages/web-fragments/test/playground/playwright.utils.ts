import { Frame, Locator, Page, Request, expect } from '@playwright/test';

export default function globalSetup({ webServer }: { webServer: { command: string } }) {
	console.log('Starting dev server with: ', webServer.command);
	console.log('         dev server url : ', process.env.PLAYGROUND_URL);
}

/**
 * Function to be used in beforeEach hook to fail tests if client-side issues such as exceptions or network errors are detected.
 */
export function failOnBrowserErrors({ page }: { page: Page }) {
	// Abort a test if an exception in the browser is detected
	page.on('pageerror', async (error) => {
		// The fragment-request-tagging tests make requests that fail on purpose, and WebKit reports those as page errors too:
		// the first attempt of the redirected download, and the keepalive request with a body that's too large. The tests can
		// end right after such a request, so check this before asking for the title, which fails once the page is closed.
		if (
			isRequestTaggingPage() &&
			/\/(download\.txt|fragment-request-tagging\/echo) due to access control checks/.test(error.message)
		) {
			return;
		}

		// ignore/allow errors for tests that test error handling
		switch (await getPageTitle()) {
			case 'WF Playground: fragment-infinite-recursion-breaker':
			case 'WF Playground: fragment-x-frame-options-deny':
			case 'WF Playground: fragment-csp':
			case 'WF Playground: reframed-deferred-scripts-errors':
				return;
		}

		// prefix error with [browser] so that it's easier to distinguish from Playwright/Node.js errors
		error.message = `[browser]: ${error.message}`;
		// rewrite stack trace to align it with the filesystem path to make stack frames easier to navigate
		error.stack = error.stack?.replace(/http:\/\/[^/]*\//g, new URL('../src/', import.meta.url).pathname);
		throw error;
	});

	// Abort a test if an network request fails (e.g. aborted requests)
	page.on('requestfailed', async (request: Request) => {
		// When the endpoint of a bound fragment redirects outside of the fragment, the host navigates to the redirect target
		// right away. If the fragment's iframe is still loading then, the browser cancels its request, like it does for any
		// iframe when its page navigates away. Check this before asking for the title, which can be empty during navigation.
		if (
			request.isNavigationRequest() &&
			request.frame() !== page.mainFrame() &&
			new URL(request.url()).pathname === '/fragment-redirects/app/redirect-out'
		) {
			return;
		}

		// The file host rejects the CORS preflight that the tagged request triggers after the redirect, on purpose. WebKit
		// reports the failure for the redirecting url, the other browsers for the file host's. The test can end right after
		// that, so check this before asking for the title too.
		if (isRequestTaggingPage() && /\/download(\.txt)?$/.test(request.url())) return;

		// ignore/allow errors for tests that test error handling
		switch (await getPageTitle()) {
			case 'WF Playground: fragment-x-frame-options-deny':
				return;
			case 'WF Playground: fragment-iframes':
				// Chromium aborts the navigation to a blob when it turns into a download
				if (request.url().startsWith('blob:') && request.failure()?.errorText === 'net::ERR_ABORTED') return;
				break;
			case 'WF Playground: reframed-self-removing-scripts':
				// this script doesn't exist on purpose
				if (request.url().endsWith('/missing.js')) return;
				break;
			case 'WF Playground: reframed-removed-stylesheets':
				// the browser cancels the request of a stylesheet that's removed while it's loading
				if (request.url().endsWith('/slow.css')) return;
				break;
			case 'WF Playground: fragment-destruction':
				// removing a fragment aborts the request for its html, and the requests of its iframe
				if (!isAborted(page, request)) break;
				if (request.headers()['x-fragment-mode'] === 'embedded') return;
				if (/\/fragment-destruction\/(slow\?|blocking\.js$)/.test(request.url())) return;
				break;
			case 'WF Playground: streamed-pierced-scripts':
				// removing a fragment aborts the request for its html
				if (isAborted(page, request) && request.headers()['x-fragment-mode'] === 'embedded') return;
				break;
			case 'WF Playground: destroyed-fragment-scripts':
				// removing or moving a fragment aborts the request for its html, and the requests of its iframe
				if (!isAborted(page, request)) break;
				if (/\/destroyed-fragment-scripts\/(fragment\?early|slow\?id=)/.test(request.url())) return;
				break;
			case 'WF Playground: fragment-lifetime':
				// a test makes the first request for the html of this fragment fail, to simulate a network failure
				if (request.url().endsWith('/fragment-lifetime/fragment?id=unbound') && !request.isNavigationRequest()) return;
				// removing a fragment aborts the request for its html, and the request for the document of its iframe
				if (!isAborted(page, request)) break;
				if (request.headers()['x-fragment-mode'] === 'embedded') return;
				if (request.isNavigationRequest() && request.url().includes('/fragment-lifetime/')) return;
				break;
			case 'WF Playground: piercing': {
				// removing a fragment that isn't ready aborts the request for the document of its iframe
				const isForAnIframe = request.isNavigationRequest() && request.frame() !== page.mainFrame();
				if (isAborted(page, request) && isForAnIframe && /\/piercing\/(\?|$)/.test(request.url())) return;
				break;
			}
			case 'WF Playground: pierced-nested-iframe-order':
				// the browser cancels the request of an iframe that's removed while it's loading
				if (request.url().endsWith('/slow.html')) return;
				break;
			case 'WF Playground: fragment-load-events':
				// the tests abort requests for this fragment, or cut their responses off, to simulate network failures
				if (/\/fragment-load-events\/fragment\?widget=(recommendations|cut-off)$/.test(request.url())) return;
				break;
			case 'WF Playground: window-stop':
				// WebKit cancels the request of the script itself, although it has run already
				if (isAborted(page, request) && request.url().endsWith('/window-stop/stop.js')) return;
				break;
			case 'WF Playground: reframed-deferred-scripts-errors':
				// these scripts don't exist on purpose
				if (/\/missing-(import|module)\.js$/.test(request.url())) return;
				break;
			case 'WF Playground: reframed-script-order':
				// this script doesn't exist on purpose
				if (request.url().endsWith('/missing.js')) return;
				break;
		}

		throw new Error(`Network request failed for: ${request.url()}` + `\n    error: ${request.failure()?.errorText})`);
	});

	// Abort a test if a network request fails with HTTP status code >= 400
	page.on('requestfinished', async (request: Request) => {
		try {
			const response = await request.response();
			if (!response) {
				throw new Error(`Network request failed for: ${request.url()}\n    error: no response`);
			}
			if (response.status() >= 400) {
				throw new Error(
					`Network request failed or: ${request.url()}` + `\n    status: ${response.status()}` + `\n    body: )`,
				);
			}
		} catch (e) {
			console.warn(
				`[playwright]: Network request failed for ${request.url()} (referrer: ${request.headers()['referer']})\n`,
				e,
			);
		}
	});

	// Relay console.log messages into terminal but only if running in VSCode
	if (process.env.VSCODE_CWD) {
		page.on('console', async (msg) => {
			console.log('[browser]:', msg);
		});
	}

	function isRequestTaggingPage(): boolean {
		return new URL(page.url()).pathname === '/fragment-request-tagging/';
	}

	async function getPageTitle(): Promise<string> {
		// wrap in try/catch because page.title() might throw if the test/page already crashed for unexpected reasons.
		try {
			return await page.title();
		} catch (e) {
			console.log(`caught error in playwright's failOnBrowserErrors when trying to retrieve page.title()`, e);
			return '';
		}
	}
}

/**
 * Whether the browser gave the request up, as it does when the page aborts a fetch or removes an iframe, and not because
 * the request failed. Only Chromium tells that reliably: it reports `net::ERR_ABORTED` for every such request. Firefox
 * reports `NS_BINDING_ABORTED` and WebKit `cancelled`, but about one in a hundred of these requests gets another text
 * there: `<unknown error>` or `NS_ERROR_FAILURE` in Firefox, which is also its text for a request that failed, and
 * `Frame load interrupted` in WebKit. So only in Chromium does a request that fails for another reason fail the test.
 */
function isAborted(page: Page, request: Request): boolean {
	const isChromium = page.context().browser()?.browserType().name() === 'chromium';
	return !isChromium || request.failure()?.errorText === 'net::ERR_ABORTED';
}

export async function getFragmentContext(fragment: Locator): Promise<Frame> {
	const fragmentId = await fragment.evaluate((element) => element.getAttribute('fragment-id'));
	await expect(fragment.page().locator(`iframe[name="wf:${fragmentId}"]`)).toBeAttached();
	// Playwright knows the frame's name only once its document has arrived, which can be after the iframe is attached
	const context = () => fragment.page().frame({ name: `wf:${fragmentId}` });
	await expect.poll(() => context() !== null).toBe(true);
	return context()!;
}

/**
 * Opens the page of a scenario, and adds a fragment to it whose response is written by the test, so that the test
 * decides where its chunks end and when they arrive. The fragment is unbound, so it's never pierced.
 */
export async function addStreamedFragment(page: Page, scenarioPath: string) {
	await page.goto(scenarioPath);
	await page.evaluate((src) => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				window.streamedResponse = controller;
			},
		});
		const originalFetch = window.fetch;
		window.fetch = async (input, init) => (input === src ? new Response(body) : originalFetch(input, init));

		const fragment = document.createElement('web-fragment');
		fragment.setAttribute('fragment-id', 'test.streamed');
		fragment.setAttribute('src', src);
		document.body.append(fragment);
	}, `${scenarioPath}streamed`);

	return {
		fragment: page.locator('web-fragment[fragment-id="test.streamed"]'),
		response: {
			write: (html: string) =>
				page.evaluate((html) => window.streamedResponse.enqueue(new TextEncoder().encode(html)), html),
			close: () => page.evaluate(() => window.streamedResponse.close()),
			fail: () => page.evaluate(() => window.streamedResponse.error(new Error('connection lost'))),
		},
	};
}

/**
 * Makes requests for the url wait until they are released.
 */
export async function holdRequests(page: Page, url: string, response?: { contentType: string; body: string }) {
	const { promise, resolve } = Promise.withResolvers<void>();
	await page.route(url, async (route) => {
		await promise;
		await (response ? route.fulfill(response) : route.continue());
	});
	return { release: resolve };
}

declare global {
	interface Window {
		streamedResponse: ReadableStreamDefaultController<Uint8Array>;
	}
}
