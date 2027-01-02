import { test, expect, type Page } from '@playwright/test';
const { beforeEach, describe, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

/** What the app shell of this scenario can do to a `<web-fragment>`, see `__lifetime.run()` in index.html. */
type Operation =
	| 'insert'
	| 'remove'
	| 'move'
	| 'moveBefore'
	| 'move an ancestor'
	| 'remove and append in one task'
	| 'insert and remove in one task'
	| 'move through a subtree that is not in the document'
	| 'remove, and append a microtask later'
	| 'remove, and append in a microtask that was queued before'
	| 'move into another document';

type ElementState = {
	connected: boolean;
	/** the load and error events that the element has fired */
	events: string[];
	/** how much of the fragment's html the element shows */
	html: 'all' | 'start' | 'none';
	styleSheets: number;
};

type Observation = {
	elements: Record<string, ElementState>;
	/** the instances of fragments whose timer ticks, as `<name of the element>#<count>` */
	running: string[];
	/** the instances that answered a resize event of the app shell's window */
	resized: string[];
	iframes: number;
	/** pierced fragments that aren't in a `<web-fragment>` */
	piercedFragments: number;
	/** what ran in the host realm */
	hostRealm: string[];
};

declare global {
	interface Window {
		__lifetime: {
			log: string[];
			session: string;
			run(operation: Operation, name: string, slot: number): void;
			observe(): Promise<Observation>;
		};
	}
}

const LOADED: ElementState = { connected: true, events: ['load'], html: 'all', styleSheets: 1 };

async function open(page: Page) {
	await page.goto('/fragment-lifetime/');
	await expect(page).toHaveTitle('WF Playground: fragment-lifetime');
	await page.waitForFunction(() => customElements.get('web-fragment-host') !== undefined);
}

/** Inserts the element with this name, and waits until its fragment has loaded. */
async function insertAndWaitForLoad(page: Page, name: string, slot: number) {
	await run(page, 'insert', name, slot);
	await expect.poll(async () => (await observeFragment(page, name)).element).toEqual(LOADED);
}

/**
 * The elements that the page shows before the one that a test is about. With piercing the gateway has rendered the bound
 * fragment into the page, where it waits for the first element with its fragment id. So a page shows it before an unbound
 * one.
 */
const SHOWN_BEFORE_AN_UNBOUND_FRAGMENT = ['bound'];
const FIRST_INSTANCES_SHOWN_BEFORE = SHOWN_BEFORE_AN_UNBOUND_FRAGMENT.map((name) => `${name}#1`);

const run = (page: Page, operation: Operation, name: string, slot = 0) =>
	page.evaluate(([operation, name, slot]) => window.__lifetime.run(operation, name, slot), [
		operation,
		name,
		slot,
	] as const);

const observe = (page: Page) => page.evaluate(() => window.__lifetime.observe());

/**
 * The name that the fragment of the element with this name reports as: all bound elements show the same fragment, which
 * knows nothing of its element, see fragment.html.
 */
const getFragmentName = (name: string) => (name.startsWith('bound') ? 'bound' : name);

/**
 * What the element with this name and its fragment look like. An element can have no instance of the fragment, or more
 * than one by mistake.
 */
async function observeFragment(page: Page, name: string) {
	const observation = await observe(page);
	const prefix = `${getFragmentName(name)}#`;
	const instancesOf = (instances: string[]) => instances.filter((instance) => instance.startsWith(prefix));
	return {
		element: observation.elements[name],
		running: instancesOf(observation.running),
		resized: instancesOf(observation.resized),
		hostRealm: observation.hostRealm,
	};
}

/** Tells the slow responses for this page from those for the pages of tests that run at the same time. */
const getSession = (page: Page) => page.evaluate(() => window.__lifetime.session);

/**
 * The names of the elements of this page whose slow response the server still holds, see serveSlowFragment() in
 * vite.config.ts.
 */
async function getHeldResponses(page: Page): Promise<string[]> {
	const prefix = `${await getSession(page)}.`;
	const ids: string[] = await (await page.request.get('/fragment-lifetime/slow-held')).json();
	return ids.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
}

const release = async (page: Page, name: string) =>
	page.request.get(`/fragment-lifetime/slow-release?id=${await getSession(page)}.${name}`);

/**
 * A fragment is alive if it has its iframe and answers: its timer ticks, its listener in the host realm is called, and
 * a click runs its code, which runs more code in the fragment realm. The iframe alone doesn't tell: WebKit keeps
 * calling a fragment whose iframe is gone. Neither does the content: the DOM of a fragment can outlive the fragment.
 */
async function expectAlive(page: Page, name: string, instance: string) {
	const element = page.locator(`web-fragment#${name}`);
	await expect(element.getByRole('heading')).toHaveText('fragment-lifetime fragment');
	await expect
		.poll(async () => {
			const { running, resized } = await observeFragment(page, name);
			return { running, resized };
		})
		.toEqual({ running: [instance], resized: [instance] });

	const clicks = Number(await element.locator('#clicks').textContent());
	await element.getByRole('button').click();
	await expect(element.locator('#clicks')).toHaveText(String(clicks + 1));
	const clickLog = async () =>
		(await page.evaluate(() => window.__lifetime.log)).filter((entry) => entry.includes(' click: '));
	await expect.poll(clickLog).toContain(`${instance} click: fragment realm`);
	expect(await clickLog()).toEqual(expect.not.arrayContaining([expect.stringContaining('host realm')]));
}

/**
 * The iframes of the fragment of the element with this name. All iframes of the page have the same name, as all are for
 * the same fragment id, and their url tells them apart, see index.html.
 */
const countIframes = (page: Page, name: string) =>
	page.evaluate((name) => {
		const iframes = [...document.querySelectorAll<HTMLIFrameElement>('iframe[name="wf:test.fragment-lifetime"]')];
		const getId = (iframe: HTMLIFrameElement) => new URL(iframe.src).searchParams.get('id') ?? 'bound';
		return iframes.filter((iframe) => getId(iframe).split('.').pop() === name).length;
	}, getFragmentName(name));

/**
 * The runs of the script at the end of the html, of all fragments that the page has shown. A fragment runs it once, when
 * the end of its html arrives.
 */
const getLateScriptRuns = async (page: Page) =>
	(await page.evaluate(() => window.__lifetime.log)).filter((entry) => entry.includes(' late script: '));

const lateScriptRunsOf = (...instances: string[]) =>
	instances.map((instance) => `${instance} late script: fragment realm`);

const MOVES = [
	['its element is removed and appended again in the same task', 'remove and append in one task'],
	['its element is moved with appendChild()', 'move'],
	['an ancestor of its element is moved', 'move an ancestor'],
	['its element is moved with moveBefore()', 'moveBefore'],
] as const;

/** Skips a test that moves an element with `moveBefore()` in a browser that doesn't have it, which is WebKit today. */
async function skipWithoutMoveBefore(page: Page, operation: Operation) {
	const missing = operation === 'moveBefore' && !(await page.evaluate(() => 'moveBefore' in Element.prototype));
	test.skip(missing, 'this browser has no moveBefore()');
}

for (const [name, shownBefore] of [
	['bound', []],
	['unbound', SHOWN_BEFORE_AN_UNBOUND_FRAGMENT],
] as const) {
	describe(`a fragment that has loaded (${name})`, () => {
		// A pierced fragment has started in the page before its element is inserted, so it's the first instance too.
		const first = `${name}#1`;
		const second = `${name}#2`;

		beforeEach(async ({ page }) => {
			await open(page);
			for (const other of shownBefore) await insertAndWaitForLoad(page, other, 2);
			await insertAndWaitForLoad(page, name, 0);
			await expectAlive(page, name, first);
		});

		for (const [title, operation] of MOVES) {
			test(`stays alive when ${title}`, async ({ page }) => {
				await skipWithoutMoveBefore(page, operation);
				await run(page, operation, name, 1);

				await expectAlive(page, name, first);
				// it keeps its state: this was the second click
				await expect(page.locator(`web-fragment#${name} #clicks`)).toHaveText('2');
				// A second load event would have followed by now, and so would a second sheet for the element's own styles.
				expect(await observeFragment(page, name)).toEqual({
					element: LOADED,
					running: [first],
					resized: [first],
					hostRealm: [],
				});
				expect(await countIframes(page, name)).toBe(1);
			});
		}

		test('is destroyed when its element is removed, and loads again when the element is inserted later', async ({
			page,
		}) => {
			await step('the app shell removes the element', async () => {
				await run(page, 'remove', name);
				await expect.poll(() => countIframes(page, name)).toBe(0);
				// like an iframe that was removed, the element has no content, and nothing of the fragment runs
				expect(await observeFragment(page, name)).toEqual({
					element: { connected: false, events: ['load'], html: 'none', styleSheets: 1 },
					running: [],
					resized: [],
					hostRealm: [],
				});
			});

			await step('the app shell inserts the element again, in another place', async () => {
				await run(page, 'insert', name, 2);
				await expect
					.poll(async () => (await observeFragment(page, name)).element)
					.toEqual({ ...LOADED, events: ['load', 'load'] });
				// the fragment starts from its html, without the state that it had
				await expect(page.locator(`web-fragment#${name} #clicks`)).toHaveText('0');
				await expectAlive(page, name, second);
				expect(await countIframes(page, name)).toBe(1);
				expect((await observe(page)).hostRealm).toEqual([]);
			});
		});

		// A move is over when the code that takes the element out of the document is done, which is when the microtasks
		// run that were queued until then. A microtask that the app shell queued before it took the element out runs
		// before that, and one that it queued afterwards runs after it, like the code after an `await`.
		test('stays alive when its element is appended in a microtask that was queued before it was removed', async ({
			page,
		}) => {
			await run(page, 'remove, and append in a microtask that was queued before', name, 1);

			await expectAlive(page, name, first);
			await expect(page.locator(`web-fragment#${name} #clicks`)).toHaveText('2');
			expect(await observeFragment(page, name)).toEqual({
				element: LOADED,
				running: [first],
				resized: [first],
				hostRealm: [],
			});
			expect(await countIframes(page, name)).toBe(1);
		});

		test('is destroyed and loads again when its element is appended a microtask after it was removed', async ({
			page,
		}) => {
			await run(page, 'remove, and append a microtask later', name, 1);

			await expect
				.poll(async () => (await observeFragment(page, name)).element)
				.toEqual({ ...LOADED, events: ['load', 'load'] });
			await expect(page.locator(`web-fragment#${name} #clicks`)).toHaveText('0');
			await expectAlive(page, name, second);
			expect(await countIframes(page, name)).toBe(1);
			expect((await observe(page)).hostRealm).toEqual([]);
		});

		test('is destroyed when its element is moved into another document, and loads again when the element is back', async ({
			page,
		}) => {
			// what an element looks like that isn't in the document of the app shell: no content, and no styles of its own
			const elsewhere = { connected: true, html: 'none', styleSheets: 0 };
			const nothingRuns = { running: [], resized: [], hostRealm: [] };

			await step('the app shell moves the element into the document of an iframe', async () => {
				await run(page, 'move into another document', name);
				await expect.poll(() => countIframes(page, name)).toBe(0);
				expect(await observeFragment(page, name)).toEqual({
					element: { ...elsewhere, events: ['load'] },
					...nothingRuns,
				});
			});

			await step('the app shell moves the element back', async () => {
				await run(page, 'insert', name, 2);
				await expect
					.poll(async () => (await observeFragment(page, name)).element)
					.toEqual({ ...LOADED, events: ['load', 'load'] });
				await expect(page.locator(`web-fragment#${name} #clicks`)).toHaveText('0');
				await expectAlive(page, name, second);
				expect(await countIframes(page, name)).toBe(1);
				expect((await observe(page)).hostRealm).toEqual([]);
			});

			// Nothing tells an element that its document is gone, so a fragment that was still running would run on.
			await step('the app shell moves the element into that document again, and removes the iframe', async () => {
				await run(page, 'move into another document', name);
				await page.evaluate(() => document.querySelector('#other-document')!.remove());
				await expect.poll(() => countIframes(page, name)).toBe(0);
				expect(await observeFragment(page, name)).toEqual({
					element: { ...elsewhere, events: ['load', 'load'] },
					...nothingRuns,
				});
			});
		});
	});
}

describe('a fragment whose html still streams', () => {
	const name = 'slow';
	const first = `${name}#1`;
	const STREAMING: ElementState = { connected: true, events: [], html: 'start', styleSheets: 1 };

	beforeEach(async ({ page }) => {
		await open(page);
		for (const other of SHOWN_BEFORE_AN_UNBOUND_FRAGMENT) await insertAndWaitForLoad(page, other, 2);
		await run(page, 'insert', name);
		// the server has sent the start of the html, with the first script, and holds the rest
		await expect
			.poll(() => observeFragment(page, name))
			.toEqual({ element: STREAMING, running: [first], resized: [first], hostRealm: [] });
		expect(await getHeldResponses(page)).toEqual([name]);
	});

	for (const [title, operation] of MOVES) {
		test(`gets the rest of its html when ${title}`, async ({ page }) => {
			await skipWithoutMoveBefore(page, operation);
			await run(page, operation, name, 1);

			await step('the fragment still runs, and still waits for the rest of its html', async () => {
				await expectAlive(page, name, first);
				expect((await observeFragment(page, name)).element).toEqual(STREAMING);
				expect(await getHeldResponses(page)).toEqual([name]);
			});

			await step('the rest of the html arrives: its script runs in the fragment realm, and load fires', async () => {
				await release(page, name);
				await expect.poll(async () => (await observeFragment(page, name)).element).toEqual(LOADED);
				await expectAlive(page, name, first);
				expect(await getLateScriptRuns(page)).toEqual(lateScriptRunsOf(...FIRST_INSTANCES_SHOWN_BEFORE, first));
				expect(await observeFragment(page, name)).toEqual({
					element: LOADED,
					running: [first],
					resized: [first],
					hostRealm: [],
				});
				expect(await countIframes(page, name)).toBe(1);
			});
		});
	}

	test('stops loading when its element is removed, and loads from the start when the element is inserted later', async ({
		page,
	}) => {
		const second = `${name}#2`;

		await step('the app shell removes the element: the browser gives the request up', async () => {
			await run(page, 'remove', name);
			await expect.poll(() => getHeldResponses(page)).toEqual([]);
			await expect.poll(() => countIframes(page, name)).toBe(0);
			expect(await observeFragment(page, name)).toEqual({
				element: { connected: false, events: [], html: 'none', styleSheets: 1 },
				running: [],
				resized: [],
				hostRealm: [],
			});
		});

		await step('the app shell inserts the element again: the fragment is requested again', async () => {
			await run(page, 'insert', name, 2);
			await expect
				.poll(() => observeFragment(page, name))
				.toEqual({ element: STREAMING, running: [second], resized: [second], hostRealm: [] });
			expect(await getHeldResponses(page)).toEqual([name]);

			await release(page, name);
			await expect.poll(async () => (await observeFragment(page, name)).element).toEqual(LOADED);
			await expectAlive(page, name, second);
			// the first fragment never got the end of its html
			expect(await getLateScriptRuns(page)).toEqual(lateScriptRunsOf(...FIRST_INSTANCES_SHOWN_BEFORE, second));
			expect((await observe(page)).hostRealm).toEqual([]);
			expect(await countIframes(page, name)).toBe(1);
		});
	});
});

test('a fragment that failed to load is loaded again when its element is removed and inserted later', async ({
	page,
}) => {
	const name = 'unbound';
	await open(page);
	for (const other of SHOWN_BEFORE_AN_UNBOUND_FRAGMENT) await insertAndWaitForLoad(page, other, 2);

	// the first request for the html of the fragment fails, as when the network is down for a moment
	let requests = 0;
	await page.route(
		({ pathname, search }) => pathname + search === `/fragment-lifetime/fragment?id=${name}`,
		(route) => {
			const isForTheHtml = route.request().headers()['x-fragment-mode'] === 'embedded';
			return isForTheHtml && ++requests === 1 ? route.abort() : route.fallback();
		},
	);

	await run(page, 'insert', name);
	await expect
		.poll(() => observeFragment(page, name))
		.toEqual({
			element: { connected: true, events: ['error'], html: 'none', styleSheets: 1 },
			running: [],
			resized: [],
			hostRealm: [],
		});

	await run(page, 'remove', name);
	await expect.poll(() => countIframes(page, name)).toBe(0);
	await run(page, 'insert', name, 1);

	await expect
		.poll(async () => (await observeFragment(page, name)).element)
		.toEqual({ ...LOADED, events: ['error', 'load'] });
	// the fragment that failed never ran, so this one is the first
	await expectAlive(page, name, `${name}#1`);
	expect(requests).toBe(2);
	expect(await countIframes(page, name)).toBe(1);
});

test('a bound element gives its fragment up when it comes back while another element shows the fragment', async ({
	page,
}) => {
	const [name, other] = ['bound', 'bound-2'];
	await open(page);
	await insertAndWaitForLoad(page, name, 0);
	await expectAlive(page, name, 'bound#1');

	// a view that leaves for another one and comes back, in one task: the other element shows the fragment by then
	await page.evaluate(
		([name, other]) => {
			window.__lifetime.run('remove', name, 0);
			window.__lifetime.run('insert', other, 1);
			window.__lifetime.run('insert', name, 2);
		},
		[name, other],
	);

	// A bound fragment shares the location of the page, so only one runs. The element that came back is a duplicate: it
	// fires error, and shows nothing.
	await expect
		.poll(() => observe(page))
		.toEqual({
			elements: {
				[name]: { connected: true, events: ['load', 'error'], html: 'none', styleSheets: 1 },
				[other]: LOADED,
			},
			running: ['bound#2'],
			resized: ['bound#2'],
			iframes: 1,
			piercedFragments: 0,
			hostRealm: [],
		});
	await expectAlive(page, other, 'bound#2');
});

/**
 * A model-based test: random steps of an app shell, and after each of them the page has to look as the model says.
 *
 * The model is the set of elements that are in the document, and for each element how many of the fragments that it
 * showed got all of their html. It knows nothing of the library. What it says:
 * - Every element in the document shows one running fragment, which answers. No other fragment runs or answers.
 * - There is one iframe for each of these elements, and no pierced fragment outside of an element.
 * - An element fires `load` once for each fragment that it showed completely. It fires nothing while it isn't in the
 *   document.
 * - An element in the document shows all of the html that the server has sent. Any other element shows nothing.
 * - The server holds a response only for an element in the document. The browser has given the others up.
 * - Nothing of a fragment runs in the host realm, and the page reports no error (failOnBrowserErrors).
 * - A page shows a bound fragment once. A bound element that comes into the document while another one shows the
 *   fragment is a duplicate: it fires `error` once, and shows nothing from then on, wherever it goes. It is the
 *   exception to the rules above.
 *
 * The html of every third unbound element is slow: the server holds its second half back until a step releases it. So
 * "in the middle of the html" is a state that steps happen in, and not a delay that they would have to hit.
 *
 * The first step is for a bound element: with piercing the gateway has rendered the bound fragment into the page, where
 * it waits for the first element with its fragment id. Every fourth element after that is a bound one too.
 *
 * The test runs three fixed seeds, so that it tells the same on every run. Seed 1 starts with a bound element that leaves
 * in the task in which it came, and seed 7 with one that stays: with piercing the first destroys the pierced fragment
 * before it is moved into the element, and the second moves it. In seed 50 a second bound element comes while the first
 * one shows the fragment, and both leave and come back. To try another seed, or to replay a failure:
 * `LIFETIME_SEED=<seed>`. Every failure names its seed and the steps so far, and the report of a run lists the steps.
 */
const SEEDS = process.env.LIFETIME_SEED ? [Number(process.env.LIFETIME_SEED)] : [1, 7, 50];
const STEPS = 30;

type ModelStep = { description: string; perform: (page: Page) => Promise<unknown> };

type ModelElement = {
	connected: boolean;
	/** whether the server has sent all html of the fragment that the element shows */
	complete: boolean;
	/** whether the fragment that the element shows has fired load */
	loaded: boolean;
	/** the load and error events that the element has fired */
	events: string[];
	/** whether the element ever got a fragment, with which it gets its own styles */
	started: boolean;
	/** a bound element that came into the document while another one showed the fragment: it shows nothing, for good */
	duplicate: boolean;
};

/** A small random number generator with a seed (mulberry32), so that a run can be repeated. */
function createRandom(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function createModel(seed: number, hasMoveBefore: boolean) {
	const random = createRandom(seed);
	const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
	const elements = new Map<string, ModelElement>();
	const names = (filter: (element: ModelElement, name: string) => boolean) =>
		[...elements].filter(([name, element]) => filter(element, name)).map(([name]) => name);
	const isSlow = (name: string) => name.startsWith('slow');
	const isBound = (name: string) => name.startsWith('bound');
	/** Whether the element shows a fragment. */
	const shows = (element: ModelElement) => element.connected && !element.duplicate;
	/** Whether another bound element shows the fragment. */
	const isTaken = (name: string) =>
		isBound(name) && names((other, otherName) => isBound(otherName) && otherName !== name && shows(other)).length > 0;

	return {
		/** Picks the next step, and applies it to the model. */
		next(): ModelStep {
			const connected = names((element) => element.connected);
			const removed = names((element) => !element.connected);
			const streaming = names((element) => shows(element) && !element.complete);

			// 'insert' is for a new element, 'insert again' for one that was removed
			const choices: Array<Operation | 'release' | 'insert again'> = [];
			if (connected.length < 5) choices.push('insert', 'insert', 'insert and remove in one task');
			if (connected.length > 0) {
				choices.push('remove', 'remove', 'move', 'moveBefore', 'move an ancestor', 'remove and append in one task');
				choices.push('move through a subtree that is not in the document');
			}
			if (removed.length > 0) choices.push('insert again', 'insert again');
			if (streaming.length > 0) choices.push('release', 'release');
			// the first step is for the bound element, see above
			const picked = elements.size === 0 ? pick(['insert', 'insert and remove in one task'] as const) : pick(choices);
			const slot = Math.floor(random() * 3);

			let name: string;
			if (picked === 'insert again') name = pick(removed);
			else if (picked === 'insert' || picked === 'insert and remove in one task') {
				const count = elements.size;
				name =
					count === 0
						? 'bound'
						: count % 4 === 0
							? `bound-${count}`
							: count % 3 === 0
								? `slow-${count}`
								: `fast-${count}`;
				const neverInserted = { connected: false, complete: false, loaded: false, started: false, duplicate: false };
				elements.set(name, { ...neverInserted, events: [] });
			} else if (picked === 'release') name = pick(streaming);
			else name = pick(connected);

			const element = elements.get(name)!;
			if (picked === 'insert' || picked === 'insert again') {
				element.connected = true;
				if (!element.duplicate && isTaken(name)) {
					element.duplicate = true;
					element.events.push('error');
				} else if (!element.duplicate) {
					// a new fragment for the element
					Object.assign(element, { complete: !isSlow(name), loaded: false, started: true });
				}
			} else if (picked === 'remove') element.connected = false;
			else if (picked === 'release') element.complete = true;
			// An element that leaves in the task in which it came got a fragment for that time, unless it's a bound one that
			// would have been a duplicate: that one learns nothing.
			else if (picked === 'insert and remove in one task') element.started = !isTaken(name);
			// a move changes nothing

			// every fragment that is complete now loads, once
			for (const element of elements.values()) {
				if (shows(element) && element.complete && !element.loaded) {
					element.loaded = true;
					element.events.push('load');
				}
			}

			if (picked === 'release') {
				return { description: `release the rest of the html of ${name}`, perform: (page) => release(page, name) };
			}
			let operation: Operation = picked === 'insert again' ? 'insert' : picked;
			let description = `${picked} ${name}, slot ${slot}`;
			if (operation === 'moveBefore' && !hasMoveBefore) {
				// so that a seed stands for the same steps in all browsers
				operation = 'move';
				description += ' (with appendChild(): this browser has no moveBefore())';
			}
			return { description, perform: (page) => run(page, operation, name, slot) };
		},

		/** What the page has to look like. */
		expected() {
			// the fragments that run, by the names that they report, see getFragmentName()
			const fragments = names(shows).map(getFragmentName).sort();
			return {
				elements: Object.fromEntries(
					[...elements].map(([name, element]) => [
						name,
						{
							connected: element.connected,
							events: element.events,
							html: !shows(element) ? 'none' : element.complete ? 'all' : 'start',
							styleSheets: element.started ? 1 : 0,
						},
					]),
				),
				running: fragments,
				resized: fragments,
				iframes: fragments.length,
				piercedFragments: 0,
				hostRealm: [],
				heldResponses: names((element, name) => shows(element) && isSlow(name) && !element.complete).sort(),
			};
		},
	};
}

/** What the page looks like, in the terms of the model: the names that the fragments report stand for them. */
async function observeForModel(page: Page) {
	const observation = await observe(page);
	const toNames = (instances: string[]) => instances.map((instance) => instance.split('#')[0]).sort();
	return {
		...observation,
		running: toNames(observation.running),
		resized: toNames(observation.resized),
		heldResponses: await getHeldResponses(page),
	};
}

for (const seed of SEEDS) {
	test(`random steps of the app shell leave one running fragment for each element that shows one (seed ${seed})`, async ({
		page,
	}) => {
		// about 30 steps of 0.2 to 0.5 seconds
		test.setTimeout(60_000);
		await open(page);
		const hasMoveBefore = await page.evaluate(() => 'moveBefore' in Element.prototype);
		const model = createModel(seed, hasMoveBefore);
		const steps: string[] = [];
		const replay = () => `seed ${seed} (LIFETIME_SEED=${seed} replays it), after: ${steps.join('; ')}`;
		const annotation = { type: 'steps', description: '' };
		test.info().annotations.push(annotation);

		for (let number = 1; number <= STEPS; number++) {
			const { description, perform } = model.next();
			steps.push(`${number}. ${description}`);
			annotation.description = steps.join('; ');
			await perform(page);
			// Chromium can keep the connection of an aborted request open for 5 seconds, also without Web Fragments, and the
			// server holds its response until then.
			await expect.poll(() => observeForModel(page), { message: replay(), timeout: 10_000 }).toEqual(model.expected());
		}

		// what a step causes late, such as a second load event, would have happened by now
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
		expect(await observeForModel(page), replay()).toEqual(model.expected());
	});
}
