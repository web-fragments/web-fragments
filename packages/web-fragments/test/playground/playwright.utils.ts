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
		// ignore/allow errors for tests that test error handling
		switch (await getPageTitle()) {
			case 'WF Playground: fragment-infinite-recursion-breaker':
			case 'WF Playground: fragment-x-frame-options-deny':
			case 'WF Playground: fragment-csp':
			case 'WF Playground: reframed-deferred-scripts-errors':
				return;
			case 'WF Playground: fragment-request-tagging':
				// WebKit reports the rejected CORS preflight of the first, tagged attempt as a page error, although
				// reframed handles the failed fetch() and retries it without the header
				if (error.message.includes('/download.txt')) return;
				break;
		}

		// prefix error with [browser] so that it's easier to distinguish from Playwright/Node.js errors
		error.message = `[browser]: ${error.message}`;
		// rewrite stack trace to align it with the filesystem path to make stack frames easier to navigate
		error.stack = error.stack?.replace(/http:\/\/[^/]*\//g, new URL('../src/', import.meta.url).pathname);
		throw error;
	});

	// Abort a test if an network request fails (e.g. aborted requests)
	page.on('requestfailed', async (request: Request) => {
		// ignore/allow errors for tests that test error handling
		switch (await getPageTitle()) {
			case 'WF Playground: fragment-x-frame-options-deny':
				return;
			case 'WF Playground: reframed-self-removing-scripts':
				// this script doesn't exist on purpose
				if (request.url().endsWith('/missing.js')) return;
				break;
			case 'WF Playground: fragment-load-events':
				// the tests abort requests for this fragment, or cut their responses off, to simulate network failures
				if (/\/fragment-load-events\/fragment\?widget=(recommendations|cut-off)$/.test(request.url())) return;
				break;
			case 'WF Playground: reframed-deferred-scripts-errors':
				// these scripts don't exist on purpose
				if (/\/missing-(import|module)\.js$/.test(request.url())) return;
				break;
			case 'WF Playground: fragment-request-tagging':
				// the file host rejects the CORS preflight that the tagged request triggers after the redirect, on purpose;
				// WebKit reports the failure for the redirecting url, the other browsers for the file host's
				if (/\/download(\.txt)?$/.test(request.url())) return;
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

export async function getFragmentContext(fragment: Locator): Promise<Frame> {
	const fragmentId = await fragment.evaluate((element) => element.getAttribute('fragment-id'));
	expect(fragment.page().locator(`iframe[name="wf:${fragmentId}"]`)).toBeAttached();
	const context = fragment.page().frame({ name: `wf:${fragmentId}` })!;
	expect(context).toBeDefined();
	return context;
}
