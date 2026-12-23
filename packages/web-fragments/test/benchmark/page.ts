import type { App } from './apps.ts';

// Expressions that the benchmark evaluates in the page. They're strings, so that they work the same way with
// the Chrome DevTools Protocol and with Playwright.

/** The document of the app: the page's own, or the one that the <web-fragment> presents to the fragment. */
const appRoot = `(document.querySelector('web-fragment')?.shadowRoot?.querySelector('web-fragment-host')?.shadowRoot ??
	(document.querySelector('web-fragment') ? undefined : document))`;

/** Installs a script that sets `__readyTime` once the app is interactive. Has to run before the page's scripts. */
export function watchForReady(app: App) {
	const isReady = app.readyText ? `element?.textContent === ${JSON.stringify(app.readyText)}` : 'element';
	return `if (window === top) (function check() {
		const element = ${appRoot}?.querySelector(${JSON.stringify(app.readySelector)});
		if (${isReady}) window.__readyTime = performance.now();
		else setTimeout(check);
	})()`;
}

/** Evaluates to the time from the start of the navigation until the app is interactive. */
export const waitForReady = `new Promise((resolve, reject) => {
	const giveUp = setTimeout(() => reject(new Error('The app is not interactive after 20s: ' + location)), 20_000);
	(function check() {
		if (window.__readyTime === undefined) return setTimeout(check, 10);
		clearTimeout(giveUp);
		resolve(window.__readyTime);
	})();
})`;

/** Lets the app finish what it does after it's interactive, such as preloading code. */
export const settle = `new Promise((resolve) => setTimeout(resolve, 300))`;

/**
 * Clicks the app's buttons in order, for a number of rounds, and evaluates to the time each click took in the median
 * round. That includes the event dispatch, the framework's work, and the layout. The first round warms up the code.
 */
export function runOperations(operations: string[], rounds = 5) {
	return `(async () => {
		const root = ${appRoot};
		const times = Object.fromEntries(${JSON.stringify(operations)}.map((name) => [name, []]));
		for (let round = 0; round <= ${rounds}; round++) {
			for (const name of Object.keys(times)) {
				const button = root.querySelector('#' + name);
				await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
				const start = performance.now();
				button.click();
				await null; // React renders in a microtask
				root.querySelector('main').getBoundingClientRect();
				if (round) times[name].push(performance.now() - start);
			}
		}
		return Object.fromEntries(
			Object.entries(times).map(([name, values]) => [name, values.sort((a, b) => a - b)[values.length >> 1]]),
		);
	})()`;
}
