import { test, expect, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

declare global {
	interface Window {
		finishedAnimations: number;
		garbage: WeakRef<object>;
	}
}

const scenario = 'reframed-computed-style-and-timeline';

/** What the page logs once it has read everything, see fragment.html. */
async function getReadings(root: Page | Locator) {
	const output = root.locator('#readings');
	await expect(output).toHaveText(/^\{.+\}$/);
	return JSON.parse((await output.textContent())!);
}

async function openAsFragment(page: Page) {
	await page.goto(`/${scenario}/`);
	const fragment = page.locator('web-fragment');
	await expect(fragment.locator('h2')).toHaveText(`${scenario} fragment`);
	return fragment;
}

test('getComputedStyle(), document.timeline and new Animation() in a fragment', async ({ page, browserName }) => {
	const onItsOwn = await step("read the styles and run the animations on the fragment's page on its own", async () => {
		// The playground has no route for a fragment's page on its own, so the test serves the file.
		await page.route(`/${scenario}-on-its-own`, (route) =>
			route.fulfill({ path: fileURLToPath(new URL('./fragment.html', import.meta.url)) }),
		);
		await page.goto(`/${scenario}-on-its-own`);
		return getReadings(page);
	});

	await step('ensure the page on its own does what the test is about', () => {
		expect(onItsOwn).toEqual({
			computedStyle: {
				position: 'relative',
				color: 'rgb(1, 2, 3)',
				customProperty: 'teal',
				pseudoElement: '"before"',
				length: expect.any(Number),
				inNestedShadowRoot: 'rgb(7, 8, 9)',
				throughDefaultView: 'relative',
				afterChange: 'rgb(9, 9, 9)',
			},
			timeline: { isDocumentTimeline: true, staysTheSame: true, advances: true, hasClockOfAnimationFrames: true },
			constructedTimeline: {
				isDocumentTimeline: true,
				hasPrototypeOfDocumentTimeline: true,
				advances: true,
				hasClockOfDocumentTimeline: true,
				countsFromOriginTime: true,
				// WebKit never starts an animation on a timeline that a script constructed, also on a page on its own
				animationEnds: browserName === 'webkit' ? expect.any(Boolean) : true,
			},
			animations: {
				constructed: { usesDocumentTimeline: true, isAnimation: true, ends: true, firesFinish: true, currentTime: 100 },
				onDocumentTimeline: { ends: true },
				// WebKit gives an instance of a subclass of Animation the prototype of Animation, also on a page on its own
				subclassed: { isAnimation: true, isSubclass: expect.any(Boolean), usesDocumentTimeline: true, ends: true },
				withoutTimeline: { timeline: null },
				ofElement: { isAnimation: true, ends: true },
				builtInSubclasses: { inheritFromAnimation: true },
				pausedHalfway: { opacity: '0.5' },
			},
		});
		expect(onItsOwn.computedStyle.length).toBeGreaterThan(0);
	});

	await step('ensure the fragment reads the same styles, and that its animations run the same', async () => {
		const fragment = await openAsFragment(page);
		expect(await getReadings(fragment)).toEqual(onItsOwn);
	});
});

test('the animations of a removed fragment end with it', async ({ page }) => {
	const fragment = await openAsFragment(page);
	await getReadings(fragment);
	const finishedAnimations = () => page.evaluate(() => window.finishedAnimations);

	await step('ensure an animation of the fragment tells the app shell that it finished', async () => {
		// starts an animation of 50 ms
		await fragment.locator('button#animate').click();
		await expect.poll(finishedAnimations).toBe(1);
	});

	await step('ensure an animation that is running when the fragment is removed tells nothing', async () => {
		// starts an animation of 300 ms, and asks the app shell to remove the fragment once it runs
		await fragment.locator('button#animate-and-leave').click();
		await expect(fragment).toHaveCount(0);
		// it would have finished by then
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await page.waitForTimeout(500);
		expect(await finishedAnimations()).toBe(1);
	});
});

test('an animation that never ends does not keep a removed fragment in memory', async ({ page, browserName }) => {
	test.skip(
		browserName === 'webkit',
		'WebKit keeps the realm of a removed iframe in memory under Playwright, also for a fragment that never animates.',
	);

	const fragment = await openAsFragment(page);
	await getReadings(fragment);
	await fragment.locator('button#animate').click();
	const isReleased = async () => {
		await page.requestGC();
		return page.evaluate(() => window.garbage.deref() === undefined);
	};
	expect(await isReleased()).toBe(false);

	await page.locator('button#remove').click();
	await expect(fragment).toHaveCount(0);
	await expect.poll(isReleased).toBe(true);
});
