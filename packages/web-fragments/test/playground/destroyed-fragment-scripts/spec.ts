import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		/** what ran, and in which realm, see index.html */
		__runs: string[];
		/** code of the fragment that the app shell can still call, see fragment.html */
		__fragmentCode?: (label: string) => void;
		/** the element that the test works with */
		__fragment: HTMLElement;
		/**
		 * The `<web-fragment-host>` in that element, which holds the DOM of its fragment. The element drops it when the
		 * fragment is destroyed, and this is what code has in its hands that still refers to nodes of that fragment.
		 */
		__fragmentDom: Element;
	}
}

const SCENARIO = 'destroyed-fragment-scripts';
const FRAGMENT_ID = `test.${SCENARIO}`;

/** The ways in which insertScripts() inserts a script into the DOM of a fragment. */
const DOM_WAYS = [
	'appendChild',
	'insertBefore',
	'insertAdjacentElement',
	'append',
	'after',
	'replaceChild',
	'nested',
	'document fragment',
	'text',
	'external',
];
/** The ways that go through the document of the fragment, so they need a fragment whose scripts ran. */
const DOCUMENT_WAYS = ['owner document', 'fragment code'];
/**
 * Code in event handler attributes, which the browser would compile in the host realm. reframed compiles it when the
 * event arrives, so these need a fragment that got ready too.
 */
const HANDLER_WAYS = ['onclick attribute', 'onerror attribute', 'onload attribute of a script'];
const WAYS = [...DOM_WAYS, ...DOCUMENT_WAYS, ...HANDLER_WAYS];

const NOT_IN_HOST_REALM = expect.not.arrayContaining([expect.stringContaining('host realm')]);

async function open(page: Page) {
	// the external script that insertScripts() inserts
	await page.route(
		({ pathname }) => pathname === `/${SCENARIO}/inserted.js`,
		(route) => {
			const label = new URL(route.request().url()).searchParams.get('label');
			const body = `parent.__runs.push('${label} external: ' + (window === parent ? 'host realm' : 'fragment realm'))`;
			return route.fulfill({ contentType: 'text/javascript', body });
		},
	);
	await page.goto(`/${SCENARIO}/`);
	await expect(page).toHaveTitle(`WF Playground: ${SCENARIO}`);
	await expect(page.locator('web-fragment').getByRole('heading')).toHaveText(`${SCENARIO} fragment`);
	await expect.poll(() => getRuns(page)).toEqual(['fragment: fragment realm', 'fragment loaded']);
	await page.evaluate(() => {
		window.__fragment = document.querySelector('web-fragment')!;
		window.__fragmentDom = window.__fragment.shadowRoot!.querySelector('web-fragment-host')!;
	});
}

const getRuns = (page: Page) => page.evaluate(() => window.__runs);

/**
 * Inserts scripts into the DOM of a fragment, `window.__fragmentDom`, in each way that reframed handles, and elements
 * with code in an event handler attribute. That's what code does that still refers to the nodes of a fragment: the app
 * shell's, or the fragment's own if something still calls it.
 *
 * Each script and handler records its label, the way it was inserted, and the realm that it ran in.
 */
function insertScripts(page: Page, label: string, ways = WAYS) {
	return page.evaluate(
		async ([label, scenario, ways]) => {
			const code = (way: string) =>
				`parent.__runs.push('${label} ${way}: ' + (window === parent ? 'host realm' : 'fragment realm'))`;
			const script = (way: string) => Object.assign(document.createElement('script'), { textContent: code(way) });
			const host = window.__fragmentDom;
			// a fragment that never got its html has only its document element
			const target = host.shadowRoot!.querySelector('#target') ?? host.shadowRoot!.querySelector('wf-document')!;

			target.appendChild(script('appendChild'));
			target.insertBefore(script('insertBefore'), target.firstChild);
			target.insertAdjacentElement('beforeend', script('insertAdjacentElement'));
			target.append(script('append'));
			target.lastElementChild!.after(script('after'));
			target.replaceChild(script('replaceChild'), target.appendChild(document.createElement('i')));

			const container = document.createElement('div');
			container.append(script('nested'));
			target.append(container);

			const documentFragment = document.createDocumentFragment();
			documentFragment.append(script('document fragment'));
			target.appendChild(documentFragment);

			// inserting text into a script that hasn't run yet runs it
			target.appendChild(document.createElement('script')).append(code('text'));

			const external = document.createElement('script');
			external.src = `/${scenario}/inserted.js?label=${encodeURIComponent(label)}`;
			if (ways.includes('onload attribute of a script')) {
				external.setAttribute('onload', code('onload attribute of a script'));
			}
			target.append(external);

			if (ways.includes('onclick attribute')) {
				const button = document.createElement('button');
				button.setAttribute('onclick', code('onclick attribute'));
				target.append(button);
				button.click();
			}
			if (ways.includes('onerror attribute')) {
				const image = document.createElement('img');
				image.setAttribute('onerror', code('onerror attribute'));
				// the handler of the attribute comes before this listener
				const failed = new Promise((resolve) => image.addEventListener('error', resolve));
				image.src = 'data:image/png,not an image';
				target.append(image);
				await failed;
			}

			if (ways.includes('owner document')) {
				// a library that asks a node for its document, to load a script into the head of that
				target.ownerDocument.head.appendChild(script('owner document'));
			}
			if (ways.includes('fragment code')) {
				try {
					window.__fragmentCode!(label);
				} catch {
					// the browser doesn't run the code of this fragment anymore
				}
			}
		},
		[label, SCENARIO, ways] as const,
	);
}

/** What the scripts with this label recorded, once the scripts that load had the time to. */
async function getRunsOf(page: Page, label: string) {
	// Scripts that the app shell inserts into its own DOM after those of the test run in the host realm.
	await page.evaluate(
		([label, scenario]) => {
			const external = document.createElement('script');
			external.src = `/${scenario}/inserted.js?label=${encodeURIComponent(label + ' done:')}`;
			document.body.append(external);
		},
		[label, SCENARIO],
	);
	const runsOfLabel = async () => (await getRuns(page)).filter((run) => run.startsWith(`${label} `));
	await expect.poll(runsOfLabel).toContain(`${label} done: external: host realm`);
	return (await runsOfLabel()).filter((run) => !run.startsWith(`${label} done:`)).sort();
}

/** Holds the document of a fragment's hidden iframe back, so that the fragment isn't ready until it's released. */
async function holdIframeDocument(page: Page, url: string) {
	const requested = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	await page.route(
		// followed by the marker of reframed's iframe
		({ pathname, search }) => (pathname + search).startsWith(url),
		async (route) => {
			const request = route.request();
			if (request.isNavigationRequest() && request.frame() !== page.mainFrame()) {
				requested.resolve();
				await released.promise;
			}
			// the request is gone if the iframe was removed meanwhile
			await route.fallback().catch(() => {});
		},
	);
	return { requested: requested.promise, release: () => released.resolve() };
}

test('the scripts that are inserted into a fragment run in the fragment realm', async ({ page }) => {
	await open(page);
	await insertScripts(page, 'live');
	expect(await getRunsOf(page, 'live')).toEqual(WAYS.map((way) => `live ${way}: fragment realm`).sort());
});

test('a script that is inserted after the element was removed never runs in the host realm', async ({ page }) => {
	await open(page);

	await step('the app shell removes the element, and something inserts scripts into the DOM that it had', async () => {
		await page.evaluate(() => window.__fragment.remove());
		await insertScripts(page, 'removed');
	});

	await step('the app shell inserts that DOM into its document, and something inserts more scripts', async () => {
		await page.evaluate(() => document.querySelector('#second-container')!.append(window.__fragmentDom));
		expect(await getRunsOf(page, 'removed')).toEqual(NOT_IN_HOST_REALM);
		await insertScripts(page, 'left behind');
		expect(await getRunsOf(page, 'left behind')).toEqual(NOT_IN_HOST_REALM);
		await page.evaluate(() => window.__fragmentDom.remove());
	});

	await step('the app shell inserts the element again, which loads the fragment again', async () => {
		await page.evaluate(() => document.querySelector('#second-container')!.append(window.__fragment));
		const loadedAgain = ['fragment: fragment realm', 'fragment loaded', 'fragment: fragment realm', 'fragment loaded'];
		await expect
			.poll(async () => (await getRuns(page)).filter((run) => run.startsWith('fragment')))
			.toEqual(loadedAgain);
		await page.evaluate(() => {
			window.__fragmentDom = window.__fragment.shadowRoot!.querySelector('web-fragment-host')!;
		});
		await insertScripts(page, 'inserted again');
		expect(await getRunsOf(page, 'inserted again')).toEqual(
			WAYS.map((way) => `inserted again ${way}: fragment realm`).sort(),
		);
		// and none of the scripts of the fragment that was destroyed
		expect(await getRunsOf(page, 'removed')).toEqual(NOT_IN_HOST_REALM);
		expect(await getRunsOf(page, 'left behind')).toEqual(NOT_IN_HOST_REALM);
	});
});

test('a script that is inserted after the element was moved runs in the fragment realm', async ({ page }) => {
	await open(page);
	// a move within the document keeps the fragment
	await page.evaluate(() => document.querySelector('#second-container')!.append(window.__fragment));
	await insertScripts(page, 'moved');
	expect(await getRunsOf(page, 'moved')).toEqual(WAYS.map((way) => `moved ${way}: fragment realm`).sort());
});

test('a script that is inserted after the app shell removed the iframe of the fragment runs nowhere', async ({
	page,
}) => {
	await open(page);
	// an app shell that tidies up its body, for example
	await page.evaluate((id) => document.querySelector(`iframe[name="wf:${id}"]`)!.remove(), FRAGMENT_ID);
	await insertScripts(page, 'without iframe');
	expect(await getRunsOf(page, 'without iframe')).toEqual([]);
	// the DOM of the fragment is still there
	await expect(page.locator('web-fragment').getByRole('heading')).toHaveText(`${SCENARIO} fragment`);
});

test('a script that is inserted into a fragment that was removed before it was ready never runs in the host realm', async ({
	page,
}) => {
	await open(page);

	const src = `/${SCENARIO}/fragment?early`;
	const iframeDocument = await holdIframeDocument(page, src);
	await page.evaluate(
		([id, src]) => {
			const fragment = document.createElement('web-fragment');
			fragment.setAttribute('fragment-id', id);
			fragment.setAttribute('src', src);
			document.body.append(fragment);
			window.__fragment = fragment;
			window.__fragmentDom = fragment.shadowRoot!.querySelector('web-fragment-host')!;
		},
		[FRAGMENT_ID, src],
	);
	await iframeDocument.requested;
	await page.evaluate(() => window.__fragment.remove());
	iframeDocument.release();

	// The fragment has no document and never ran, so there is only its DOM to insert into.
	await insertScripts(page, 'early', DOM_WAYS);
	// the app shell inserts that DOM into its document
	await page.evaluate(() => document.querySelector('#second-container')!.append(window.__fragmentDom));
	expect(await getRunsOf(page, 'early')).toEqual(NOT_IN_HOST_REALM);
});

test('the rest of the html that arrives after the element was moved runs in the fragment realm', async ({ page }) => {
	await open(page);

	// the script in the first half of the html, see serveSlowFragment() in vite.config.ts
	await page.route(`**/${SCENARIO}/blocking.js`, (route) =>
		route.fulfill({ contentType: 'text/javascript', body: '' }),
	);
	// the same test runs in another browser at the same time, and holds responses with the same ids
	const run = randomUUID();
	const slowFragment = async (id: string) => {
		await page.evaluate(
			([id, fragmentId, scenario, run]) => {
				const fragment = document.createElement('web-fragment');
				fragment.id = id;
				fragment.setAttribute('fragment-id', fragmentId);
				fragment.setAttribute('src', `/${scenario}/slow?id=${id}&run=${run}`);
				document.querySelector('#first-container')!.append(fragment);
			},
			[id, FRAGMENT_ID, SCENARIO, run],
		);
		const fragment = page.locator(`web-fragment#${id}`);
		await expect(fragment.getByText('after the script')).toBeVisible();
		return { fragment, release: () => page.request.get(`/${SCENARIO}/slow-release?id=${id}&run=${run}`) };
	};

	const moved = await slowFragment('moved');
	await moved.fragment.evaluate((fragment) => document.querySelector('#second-container')!.append(fragment));
	await moved.release();

	// control: a fragment that stays gets the rest of its html after that, and runs the script in it
	const kept = await slowFragment('kept');
	await kept.release();
	await expect(kept.fragment.getByRole('heading')).toHaveText(['loading', 'loaded']);
	await expect.poll(() => getRuns(page)).toContain('kept late script: fragment realm');

	// a move within the document keeps the fragment, which goes on loading
	await expect(moved.fragment.getByRole('heading')).toHaveText(['loading', 'loaded']);
	expect(await getRunsOf(page, 'moved')).toEqual(['moved late script: fragment realm']);
});
