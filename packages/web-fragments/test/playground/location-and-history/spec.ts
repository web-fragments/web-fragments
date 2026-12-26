import { test, expect, Locator, Frame } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

let mainSection: Locator;
let boundFragment: Locator;
let unboundFragment: Locator;
let boundContext: Frame;
let unboundContext: Frame;
let main: {
	locationHref: () => Promise<string>;
	historyLength: () => Promise<number>;
	popstateCount: () => Promise<number>;
	back: () => Promise<void>;
	forward: () => Promise<void>;
	softNavToFooButton: Locator;
	softNavToBarButton: Locator;
	hardNavToBazButton: Locator;
	reloadButton: Locator;
};
let bound: {
	locationHref: () => Promise<string>;
	historyLength: () => Promise<number>;
	popstateCount: () => Promise<number>;
	back: () => Promise<void>;
	forward: () => Promise<void>;
	softNavToFooButton: Locator;
	softNavToBarButton: Locator;
	hardNavToBazButton: Locator;
	reloadButton: Locator;
};

let unbound: {
	locationHref: () => Promise<string>;
	historyLength: () => Promise<number>;
	popstateCount: () => Promise<number>;
	back: () => Promise<void>;
	forward: () => Promise<void>;
	softNavToFooButton: Locator;
	softNavToBarButton: Locator;
	hardNavToBazButton: Locator;
	reloadButton: Locator;
};

beforeEach(async ({ page, browserName }) => {
	// Even though Firefox starts at about:blank, this initial navigation isn't recorded as a normal window.history record.
	// For this reason, we explicitly navigate to about:blank, which enable history.length and history.back() to work correctly.
	// Only Firefox behaves like this, chrome and webkit create a normal history record for the initial about:blank navigation.
	if (browserName === 'firefox') {
		await page.goto('about:blank');
	}

	await expect(page).toHaveURL('about:blank');
	await page.goto('/location-and-history/');

	mainSection = page.locator('body > section');
	main = {
		locationHref: async () => await page.evaluate(() => location.href),
		historyLength: async () => await page.evaluate(() => history.length),
		popstateCount: async () => await page.locator('#mainPopstate').textContent(),
		back: () => page.evaluate(() => history.back()),
		forward: () => page.evaluate(() => history.forward()),
		softNavToFooButton: mainSection.locator('button#softNavToFoo'),
		softNavToBarButton: mainSection.locator('button#softNavToBar'),
		hardNavToBazButton: mainSection.locator('button#hardNavToBaz'),
		reloadButton: mainSection.locator('button#reload'),
	};

	boundFragment = page.locator('web-fragment[fragment-id="location-and-history"]');
	unboundFragment = page.locator('web-fragment[fragment-id="unbound"]');

	boundContext = await getFragmentContext(boundFragment);
	unboundContext = await getFragmentContext(unboundFragment);

	bound = {
		locationHref: async () => (await getFragmentContext(boundFragment)).evaluate(() => location.href),
		historyLength: async () => (await getFragmentContext(boundFragment)).evaluate(() => history.length),
		popstateCount: () => boundFragment.locator('#popstate').textContent(),
		back: () => boundContext.evaluate(() => history.back()),
		forward: () => boundContext.evaluate(() => history.forward()),
		softNavToFooButton: boundFragment.locator('button#softNavToFoo'),
		softNavToBarButton: boundFragment.locator('button#softNavToBar'),
		hardNavToBazButton: boundFragment.locator('button#hardNavToBaz'),
		reloadButton: boundFragment.locator('button#reload'),
	};

	unbound = {
		locationHref: async () => (await getFragmentContext(unboundFragment)).evaluate(() => location.href),
		historyLength: async () => (await getFragmentContext(unboundFragment)).evaluate(() => history.length),
		popstateCount: () => unboundFragment.locator('#popstate').textContent(),
		back: () => unboundContext.evaluate(() => history.back()),
		forward: () => unboundContext.evaluate(() => history.forward()),
		softNavToFooButton: unboundFragment.locator('button#softNavToFoo'),
		softNavToBarButton: unboundFragment.locator('button#softNavToBar'),
		hardNavToBazButton: unboundFragment.locator('button#hardNavToBaz'),
		reloadButton: unboundFragment.locator('button#reload'),
	};
});

test('location.href initialization', async ({ page }) => {
	await step('ensure the test harness app loaded', async () => {
		await expect(page).toHaveTitle('WF Playground: location-and-history');
		await expect(page.locator('h1')).toHaveText('WF Playground: location-and-history');
	});
	await step('ensure that initial location.href of the main frame is correct', async () => {
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	});
	await step('ensure that initial location.href of the unbound fragment is its src', async () => {
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
	});
	await step('ensure that initial location.href of the bound fragment is the main location.href', async () => {
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	});
});

test('changing main location.href should only impact the main frame and bound fragment', async () => {
	// soft nav to /foo
	await main.softNavToFooButton.click();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	// the initiating context should not receive a popstate event, while non-initiating contexts should
	expect(await main.popstateCount()).toBe('0');
	expect(await bound.popstateCount()).toBe('1');
	expect(await unbound.popstateCount()).toBe('0');

	// soft nav to /bar
	await main.softNavToBarButton.click();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await main.popstateCount()).toBe('0');
	expect(await bound.popstateCount()).toBe('2');
	expect(await unbound.popstateCount()).toBe('0');
});

test('changing location.href from a bound fragment should only impact the main frame and bound fragment', async () => {
	// soft nav to /foo
	await bound.softNavToFooButton.click();
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	// the initiating context should not receive a popstate event, while non-initiating contexts should
	expect(await main.popstateCount()).toBe('1');
	expect(await bound.popstateCount()).toBe('0');
	expect(await unbound.popstateCount()).toBe('0');

	// soft nav to /bar
	await bound.softNavToBarButton.click();
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await main.popstateCount()).toBe('2');
	expect(await bound.popstateCount()).toBe('0');
	expect(await unbound.popstateCount()).toBe('0');
});

test('changing unbound location.href should only impact itself and not other fragments or main', async () => {
	// soft nav to /foo
	await unbound.softNavToFooButton.click();
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);

	// soft nav to /bar
	await unbound.softNavToBarButton.click();
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
});

test('back and forward via browser buttons or history.forward()/.back() should work correctly after navigation in the main context', async ({
	page,
}) => {
	await main.softNavToFooButton.click();
	await main.softNavToBarButton.click();

	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await main.back();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await page.goBack();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await main.forward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await page.goForward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
});

test('back and forward via browser buttons or history.forward()/.back() should work correctly after navigation in a bound fragment', async ({
	page,
}) => {
	await bound.softNavToFooButton.click();
	await bound.softNavToBarButton.click();

	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await main.back();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await page.goBack();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await main.forward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await page.goForward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await bound.back();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

	await bound.forward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
});

test('history.forward()/.back() in a unbound fragment should update location and history within the fragment only', async () => {
	await unbound.softNavToFooButton.click();
	await unbound.softNavToBarButton.click();

	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);

	await unbound.back();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);

	await unbound.forward();
	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
});

test('history.go() in an unbound fragment should update location and history within the fragment only', async ({
	page,
}) => {
	// an entry that a traversal of the page's history would leave
	await page.evaluate(() => history.pushState({}, '', '?app-shell'));
	await unbound.softNavToFooButton.click();
	await unbound.softNavToBarButton.click();

	for (const [delta, expected] of [
		[-1, /\/foo$/],
		[1, /\/bar$/],
		[-2, /\/location-and-history\/unbound/],
		// there are no such entries
		[-1, /\/location-and-history\/unbound/],
		[5, /\/location-and-history\/unbound/],
	] as const) {
		await step(`go(${delta})`, async () => {
			await unboundContext.evaluate((delta) => history.go(delta), delta);
			expect(await unbound.locationHref()).toMatch(expected);
		});
	}
	// traversing the page's history is asynchronous, so give it time to happen
	// eslint-disable-next-line playwright/no-wait-for-timeout
	await page.waitForTimeout(200);
	expect(await main.locationHref()).toMatch(/\?app-shell$/);
	expect(await bound.locationHref()).toMatch(/\?app-shell$/);
	expect(await unbound.historyLength()).toBe(3);
});

test('history.go(0) in an unbound fragment should reload only the fragment', async ({ page }) => {
	await page.evaluate(() => Object.assign(window, { sameDocument: true }));
	await unboundContext.evaluate(() => Object.assign(window, { sameDocument: true }));
	await unboundContext.evaluate(() => history.go(0));

	const fragment = page.locator('web-fragment[fragment-id="unbound"]');
	await expect
		.poll(async () => {
			const context = await getFragmentContext(fragment);
			return context.evaluate(() => 'sameDocument' in window);
		})
		.toBe(false);
	expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true);
});

test("history.go() and history.scrollRestoration in a bound fragment act on the app shell's history", async ({
	page,
}) => {
	await boundContext.evaluate(() => {
		history.scrollRestoration = 'manual';
		history.pushState({}, '', '/foo');
	});
	expect(await page.evaluate(() => history.scrollRestoration)).toBe('manual');
	expect(await main.locationHref()).toMatch(/\/foo$/);

	await boundContext.evaluate(() => history.go(-1));
	await expect.poll(() => main.locationHref()).toMatch(/\/location-and-history\/$/);
	await expect.poll(() => bound.locationHref()).toMatch(/\/location-and-history\/$/);
});

test('bfcache should not cause bound fragment to be mistaken for the shell app even though they share the same url', async ({
	page,
}) => {
	await expect(page).toHaveURL(/http:\/\/localhost:\d+\/location-and-history\//);
	await expect(page).toHaveTitle('WF Playground: location-and-history');

	expect(await main.historyLength()).toBe(2);

	await page.goBack();

	await expect(page).toHaveURL('about:blank');
	await expect(page).toHaveTitle('');

	await page.goForward();

	await expect(page).toHaveTitle('WF Playground: location-and-history');
	expect(await page.evaluate(() => document.title)).toBe('WF Playground: location-and-history');

	expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
	expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);
});

test('unbound fragment should not participate in history management', async () => {
	expect(await main.historyLength()).toBe(2);
	expect(await bound.historyLength()).toBe(2);
	expect(await unbound.historyLength()).toBe(1);

	await step('unbound fragment can still pushState and replaceState to enable internal routing', async () => {
		await unbound.softNavToFooButton.click();

		// should not add history records to the main history
		expect(await main.historyLength()).toBe(2);
		expect(await bound.historyLength()).toBe(2);
		expect(await unbound.historyLength()).toBe(2);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);

		await unbound.softNavToBarButton.click();
		expect(await main.historyLength()).toBe(2);
		expect(await unbound.historyLength()).toBe(3);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);

		await unbound.back();
		await unbound.back();
		expect(await main.historyLength()).toBe(2);
		expect(await unbound.historyLength()).toBe(3);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\/unbound/);

		await unbound.softNavToBarButton.click();
		expect(await main.historyLength()).toBe(2);
		// we dropped one history record because the history has been forked and rewritten by the last navigation to /bar
		expect(await unbound.historyLength()).toBe(2);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	});

	await step('browser back and forward buttons should not affect unbound fragments', async () => {
		await bound.softNavToFooButton.click();
		expect(await main.historyLength()).toBe(3);
		expect(await bound.historyLength()).toBe(3);
		expect(await unbound.historyLength()).toBe(2);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
		await unbound.softNavToBarButton.click();
		expect(await main.historyLength()).toBe(3);
		expect(await bound.historyLength()).toBe(3);
		expect(await unbound.historyLength()).toBe(3);

		// history.forward() and history.back() in a unbound fragment should not affect main navigation
		await bound.back();
		expect(await main.historyLength()).toBe(3);
		expect(await bound.historyLength()).toBe(3);
		expect(await unbound.historyLength()).toBe(3);
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/location-and-history\//);
		expect(await unbound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
	});
});

test('patched history property on bound fragment window should be configurable and re-patchable', async () => {
	const isConfigurable = await boundContext.evaluate(
		() => Object.getOwnPropertyDescriptor(window, 'history')?.configurable === true,
	);
	expect(isConfigurable).toBe(true);

	const canRedefine = await boundContext.evaluate(() => {
		try {
			const proxy = window.history;
			Object.defineProperty(window, 'history', {
				get() {
					return proxy;
				},
				configurable: true,
			});
			return true;
		} catch {
			return false;
		}
	});
	expect(canRedefine).toBe(true);
});

test('patched history methods on unbound fragment should be writable, configurable, and re-patchable', async () => {
	const descriptors = await unboundContext.evaluate(() => ({
		pushStateWritable: Object.getOwnPropertyDescriptor(History.prototype, 'pushState')?.writable === true,
		pushStateConfigurable: Object.getOwnPropertyDescriptor(History.prototype, 'pushState')?.configurable === true,
		backWritable: Object.getOwnPropertyDescriptor(History.prototype, 'back')?.writable === true,
		backConfigurable: Object.getOwnPropertyDescriptor(History.prototype, 'back')?.configurable === true,
		forwardWritable: Object.getOwnPropertyDescriptor(History.prototype, 'forward')?.writable === true,
		forwardConfigurable: Object.getOwnPropertyDescriptor(History.prototype, 'forward')?.configurable === true,
		replaceStateWritable: Object.getOwnPropertyDescriptor(History.prototype, 'replaceState')?.writable === true,
		replaceStateConfigurable: Object.getOwnPropertyDescriptor(History.prototype, 'replaceState')?.configurable === true,
		lengthConfigurable: Object.getOwnPropertyDescriptor(History.prototype, 'length')?.configurable === true,
	}));

	expect(descriptors.pushStateWritable).toBe(true);
	expect(descriptors.pushStateConfigurable).toBe(true);
	expect(descriptors.backWritable).toBe(true);
	expect(descriptors.backConfigurable).toBe(true);
	expect(descriptors.forwardWritable).toBe(true);
	expect(descriptors.forwardConfigurable).toBe(true);
	expect(descriptors.replaceStateWritable).toBe(true);
	expect(descriptors.replaceStateConfigurable).toBe(true);
	expect(descriptors.lengthConfigurable).toBe(true);

	const canMonkeyPatch = await unboundContext.evaluate(() => {
		try {
			const original = history.pushState.bind(history);
			history.pushState = function (...args) {
				return original(...args);
			};
			return true;
		} catch {
			return false;
		}
	});
	expect(canMonkeyPatch).toBe(true);
});

test('bound fragments follow the host app without patching its history methods', async ({ page }) => {
	const ownProperties = await page.evaluate(() => Object.getOwnPropertyNames(history));
	expect(ownProperties).toEqual([]);
});

/** Records the path of each popstate event the bound fragment gets, and returns those recorded since the last call. */
async function recordBoundPopstateEvents() {
	await boundContext.evaluate(() => {
		const w = window as typeof window & { popstatePaths: string[] };
		w.popstatePaths = [];
		window.addEventListener('popstate', () => w.popstatePaths.push(location.pathname + location.hash));
	});
	return () =>
		boundContext.evaluate(() => (window as typeof window & { popstatePaths: string[] }).popstatePaths.splice(0));
}

test('a bound fragment gets one popstate event for each navigation in the host app', async ({ page }) => {
	const takePopstateEvents = await recordBoundPopstateEvents();

	await step('pushState and replaceState', async () => {
		await page.evaluate(() => history.pushState({}, '', '/foo'));
		await page.evaluate(() => history.replaceState({}, '', '/bar'));
		expect(await takePopstateEvents()).toEqual(['/foo', '/bar']);
	});

	await step('hash navigation', async () => {
		await page.evaluate(() => (location.hash = 'section'));
		await expect.poll(() => main.popstateCount()).toBe('1');
		expect(await takePopstateEvents()).toEqual(['/bar#section']);
	});

	await step('back and forward', async () => {
		await main.back();
		await expect.poll(() => main.popstateCount()).toBe('2');
		expect(await takePopstateEvents()).toEqual(['/bar']);

		await main.forward();
		await expect.poll(() => main.popstateCount()).toBe('3');
		expect(await takePopstateEvents()).toEqual(['/bar#section']);
	});
});

test('a bound fragment gets a popstate event when the host app goes back from an entry the fragment pushed', async ({
	page,
}) => {
	const takePopstateEvents = await recordBoundPopstateEvents();

	await page.evaluate(() => history.pushState({}, '', '/foo'));
	await boundContext.evaluate(() => history.pushState({}, '', '/bar'));
	expect(await takePopstateEvents()).toEqual(['/foo']);

	await main.back();
	await expect.poll(takePopstateEvents).toEqual(['/foo']);
	expect(await bound.locationHref()).toMatch(/\/foo$/);
});

test('a bound fragment follows navigations that the host app intercepts with the Navigation API', async ({ page }) => {
	const takePopstateEvents = await recordBoundPopstateEvents();

	await page.evaluate(async () => {
		navigation.addEventListener('navigate', (event) => event.intercept({ handler: async () => {} }), { once: true });
		await navigation.navigate('/intercepted').finished;
	});

	expect(await takePopstateEvents()).toEqual(['/intercepted']);
	expect(await bound.locationHref()).toMatch(/\/intercepted$/);
});

/** Registers the test that a bound fragment can patch its history methods, so it runs with and without the Navigation API. */
function testFragmentHistoryPatches() {
	test("a bound fragment can patch history methods without changing the app shell's methods", async ({ page }) => {
		const appShellMethods = await page.evaluate(() => [history.pushState.name, history.replaceState.name]);

		await step('patch pushState() by assignment and replaceState() with defineProperty, as routers do', async () => {
			const patchesStick = await boundContext.evaluate(() => {
				const w = window as typeof window & { patchCalls: string[] };
				w.patchCalls = [];
				const pushState = history.pushState;
				const replaceState = history.replaceState;
				const pushPatch = function (state: unknown, title: string, url?: string | URL | null) {
					w.patchCalls.push(`pushState ${url}`);
					return pushState.call(history, state, title, url);
				};
				const replacePatch = function (state: unknown, title: string, url?: string | URL | null) {
					w.patchCalls.push(`replaceState ${url}`);
					return replaceState.call(history, state, title, url);
				};
				history.pushState = pushPatch;
				Object.defineProperty(history, 'replaceState', { value: replacePatch, writable: true, configurable: true });
				return history.pushState === pushPatch && history.replaceState === replacePatch;
			});
			expect(patchesStick).toBe(true);
			expect(await page.evaluate(() => [history.pushState.name, history.replaceState.name])).toEqual(appShellMethods);
		});

		await step("the fragment's own navigations run its patches and reach the app shell", async () => {
			await boundContext.evaluate(() => history.pushState({}, '', '/from-fragment'));
			await boundContext.evaluate(() => history.replaceState({}, '', '/replaced-by-fragment'));
			expect(await main.locationHref()).toMatch(/\/replaced-by-fragment$/);
			expect(await bound.locationHref()).toMatch(/\/replaced-by-fragment$/);
			expect(
				await boundContext.evaluate(() => (window as typeof window & { patchCalls: string[] }).patchCalls),
			).toEqual(['pushState /from-fragment', 'replaceState /replaced-by-fragment']);
		});

		await step("the app shell's navigations don't run the fragment's patches", async () => {
			await page.evaluate(() => history.pushState({}, '', '/from-app-shell'));
			await page.evaluate(() => history.replaceState({}, '', '/replaced-by-app-shell'));
			expect(await main.locationHref()).toMatch(/\/replaced-by-app-shell$/);
			expect(await bound.locationHref()).toMatch(/\/replaced-by-app-shell$/);
			expect(
				await boundContext.evaluate(() => (window as typeof window & { patchCalls: string[] }).patchCalls.length),
			).toBe(2);
		});

		await step('deleting a patch restores the original method in the fragment', async () => {
			const restored = await boundContext.evaluate(() => {
				const patch = history.pushState;
				delete (history as Partial<History>).pushState;
				return history.pushState !== patch && history.pushState === history.pushState;
			});
			expect(restored).toBe(true);
		});
	});

	test("a fragment can patch History.prototype without changing the app shell's methods", async ({ page }) => {
		const patchPrototype = () => {
			const w = window as typeof window & { patchCalls: string[] };
			w.patchCalls = [];
			for (const method of ['pushState', 'replaceState'] as const) {
				const original = History.prototype[method];
				History.prototype[method] = function (state, title, url) {
					w.patchCalls.push(`${method} ${url}`);
					return original.call(this, state, title, url);
				};
			}
		};
		const patchCalls = (context: Frame) =>
			context.evaluate(() => (window as typeof window & { patchCalls: string[] }).patchCalls);
		await boundContext.evaluate(patchPrototype);
		await unboundContext.evaluate(patchPrototype);

		await step("a bound fragment's navigations run its patches and reach the app shell", async () => {
			await boundContext.evaluate(() => history.pushState({ from: 'bound' }, '', '/bound'));
			expect(await main.locationHref()).toMatch(/\/bound$/);
			expect(await bound.locationHref()).toMatch(/\/bound$/);
			expect(await page.evaluate(() => history.state)).toEqual({ from: 'bound' });
			expect(await boundContext.evaluate(() => history.state)).toEqual({ from: 'bound' });
			expect(await patchCalls(boundContext)).toEqual(['pushState /bound']);
		});

		await step("an unbound fragment's navigations run its patches and stay in the fragment", async () => {
			await unboundContext.evaluate(() => history.pushState({}, '', '/next'));
			expect(await main.locationHref()).toMatch(/\/bound$/);
			expect(await unbound.locationHref()).toMatch(/\/next$/);
			await unboundContext.evaluate(() => history.back());
			expect(await unbound.locationHref()).not.toMatch(/\/next$/);
			expect(await patchCalls(unboundContext)).toEqual(['pushState /next']);
		});

		await step("the app shell's navigations don't run the patches", async () => {
			await page.evaluate(() => history.replaceState({}, '', '/app-shell'));
			expect(await bound.locationHref()).toMatch(/\/app-shell$/);
			expect(await patchCalls(boundContext)).toEqual(['pushState /bound']);
			expect(await patchCalls(unboundContext)).toEqual(['pushState /next']);
		});
	});
}

testFragmentHistoryPatches();

test("a bound fragment gets a popstate event when the app shell redirects during the fragment's pushState()", async ({
	page,
}) => {
	const takePopstateEvents = await recordBoundPopstateEvents();

	// the app shell redirects /foo to /redirected, as a router can do from a currententrychange listener
	await page.evaluate(() => {
		navigation.addEventListener('currententrychange', () => {
			if (location.pathname === '/foo') history.replaceState({}, '', '/redirected');
		});
	});

	await boundContext.evaluate(() => history.pushState({}, '', '/foo'));

	expect(await main.locationHref()).toMatch(/\/redirected$/);
	expect(await bound.locationHref()).toMatch(/\/redirected$/);
	expect(await takePopstateEvents()).toEqual(['/redirected']);
});

test.describe('in browsers without the Navigation API', () => {
	// The outer beforeEach already loaded the page, so load it again without window.navigation.
	beforeEach(async ({ page }) => {
		await page.addInitScript(() => delete (window as Partial<typeof window>).navigation);
		await page.goto('/location-and-history/');
		expect(await page.evaluate(() => 'navigation' in window)).toBe(false);
		boundContext = await getFragmentContext(boundFragment);
		unboundContext = await getFragmentContext(unboundFragment);
	});

	test('a bound fragment gets one popstate event for each navigation in the host app', async ({ page }) => {
		const takePopstateEvents = await recordBoundPopstateEvents();

		await page.evaluate(() => history.pushState({}, '', '/foo'));
		await page.evaluate(() => history.replaceState({}, '', '/bar'));
		expect(await takePopstateEvents()).toEqual(['/foo', '/bar']);

		await page.evaluate(() => (location.hash = 'section'));
		await expect.poll(() => main.popstateCount()).toBe('1');
		expect(await takePopstateEvents()).toEqual(['/bar#section']);

		await main.back();
		await expect.poll(() => main.popstateCount()).toBe('2');
		expect(await takePopstateEvents()).toEqual(['/bar']);
	});

	testFragmentHistoryPatches();

	test('host app can wrap history methods after a bound fragment initializes', async ({ page }) => {
		const takePopstateEvents = await recordBoundPopstateEvents();

		const wrappedCalls = await page.evaluate(() => {
			const calls: string[] = [];
			const { pushState, replaceState } = history;
			history.pushState = (state, title, url) => {
				calls.push(`pushState ${url}`);
				return pushState.call(history, state, title, url);
			};
			history.replaceState = (state, title, url) => {
				calls.push(`replaceState ${url}`);
				return replaceState.call(history, state, title, url);
			};
			history.pushState({}, '', '/foo');
			history.replaceState({}, '', '/bar');
			return calls;
		});

		expect(wrappedCalls).toEqual(['pushState /foo', 'replaceState /bar']);
		expect(await takePopstateEvents()).toEqual(['/foo', '/bar']);
	});
});

test('host app can wrap history methods after a bound fragment initializes', async ({ page }) => {
	await step('wrap pushState and replaceState the way Qwik Router does, by assigning to them', async () => {
		const result = await page.evaluate(() => {
			const w = window as typeof window & { wrappedCalls: string[] };
			w.wrappedCalls = [];
			const pushState = history.pushState;
			const replaceState = history.replaceState;
			const pushWrapper = (state: unknown, title: string, url?: string | URL | null) => {
				w.wrappedCalls.push(`pushState ${url}`);
				return pushState.call(history, state, title, url);
			};
			const replaceWrapper = (state: unknown, title: string, url?: string | URL | null) => {
				w.wrappedCalls.push(`replaceState ${url}`);
				return replaceState.call(history, state, title, url);
			};
			let error: string | null = null;
			try {
				history.pushState = pushWrapper;
				history.replaceState = replaceWrapper;
			} catch (e) {
				error = String(e);
			}
			return {
				error,
				pushStateIsWrapper: history.pushState === pushWrapper,
				replaceStateIsWrapper: history.replaceState === replaceWrapper,
			};
		});
		expect(result).toEqual({ error: null, pushStateIsWrapper: true, replaceStateIsWrapper: true });
	});

	await step('navigations in the host app run the wrapper and still reach the bound fragment', async () => {
		await main.softNavToFooButton.click();
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/foo/);
		expect(await bound.popstateCount()).toBe('1');
		expect(await unbound.popstateCount()).toBe('0');

		await page.evaluate(() => history.replaceState({}, '', '/bar'));
		expect(await main.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
		expect(await bound.locationHref()).toMatch(/http:\/\/localhost:\d+\/bar/);
		expect(await bound.popstateCount()).toBe('2');

		expect(await page.evaluate(() => (window as typeof window & { wrappedCalls: string[] }).wrappedCalls)).toEqual([
			'pushState /foo',
			'replaceState /bar',
		]);
	});
});

test('hard nav and reload behavior in a bound fragment', async ({ page }) => {
	// cause some navigations so that we update state and can verify that we actually reloaded
	await bound.softNavToFooButton.click();
	await main.back();
	expect(await main.popstateCount()).toBe('2');

	bound.reloadButton.click();
	await page.waitForEvent('load', {
		predicate: (page) => {
			expect(page.url()).toMatch(/location-and-history\/$/);
			return true;
		},
	});

	// popstateCount is now 0 because we reloaded
	expect(await main.popstateCount()).toBe('0');

	bound.hardNavToBazButton.click();
	await page.waitForEvent('load', {
		predicate: (page) => {
			expect(page.url()).toMatch(/baz$/);
			return true;
		},
	});

	page.goBack();
	await page.waitForEvent('load', {
		predicate: (page) => {
			expect(page.url()).toMatch(/location-and-history\/$/);
			return true;
		},
	});
});
