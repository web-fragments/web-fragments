import { firefox, webkit } from '@playwright/test';
import type { App } from './apps.ts';
import { launchChromium } from './chromium.ts';
import { runOperations, settle, waitForReady, watchForReady } from './page.ts';
import { cpuTimeOf, memoryOf, trackProcesses } from './process-usage.ts';

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

/** What one load of an app cost. */
export type Sample = {
	/** From the start of the navigation until the app is interactive, in ms */
	loadTime: number;
	/** CPU time of loading the app, in ms. Chromium: of the page's main thread. Others: of all browser processes. */
	loadCpu: number;
	/** Chromium: JS heap, DOM and buffers after garbage collection, in bytes. Others: memory of all browser processes. */
	memory: number;
	/** The time of each operation, in ms, for an app that has operations */
	operations?: Record<string, number>;
};

export type Measure = (app: App, url: string) => Promise<Sample>;

export async function launch(browserName: BrowserName) {
	return browserName === 'chromium' ? measureChromium() : measureWithPlaywright(browserName);
}

async function measureChromium() {
	const browser = await launchChromium();

	const measure: Measure = async (app, url) => {
		const page = await browser.newPage();
		const cpuTime = async () => {
			const { metrics } = await page.send('Performance.getMetrics');
			return metrics.find(({ name }: { name: string }) => name === 'ThreadTime').value * 1000;
		};
		await page.send('Performance.enable', { timeDomain: 'threadTicks' });
		await page.send('Page.enable');
		await page.send('Page.addScriptToEvaluateOnNewDocument', { source: watchForReady(app) });

		const cpuBefore = await cpuTime();
		await page.send('Page.navigate', { url });
		const loadTime = await page.evaluate(waitForReady);
		await page.evaluate(settle);
		const loadCpu = (await cpuTime()) - cpuBefore;

		await page.send('HeapProfiler.enable');
		// the second collection frees what the finalizers of the first one released
		await page.send('HeapProfiler.collectGarbage');
		await page.send('HeapProfiler.collectGarbage');
		const heap = await page.send('Runtime.getHeapUsage');
		const memory = heap.usedSize + heap.embedderHeapUsedSize + heap.backingStorageSize;

		const operations = app.operations && (await page.evaluate(runOperations(app.operations)));
		await page.close();
		return { loadTime, loadCpu, memory, operations };
	};

	return { version: browser.version, measure, close: browser.close };
}

/**
 * Firefox and WebKit have no API for the memory and CPU time of a page, so this measures the whole browser, and starts
 * a new one for each sample.
 */
async function measureWithPlaywright(browserName: 'firefox' | 'webkit') {
	const browserType = { firefox, webkit }[browserName];
	const browser = await browserType.launch();
	const version = `${browserName === 'firefox' ? 'Firefox' : 'WebKit'}/${browser.version()}`;
	await browser.close();

	const measure: Measure = async (app, url) => {
		const { launched, pids } = await trackProcesses(() => browserType.launch(), browserType.executablePath());
		try {
			const page = await launched.newPage();
			await page.addInitScript({ content: watchForReady(app) });
			const cpuBefore = cpuTimeOf(pids());
			await page.goto(url, { waitUntil: 'commit' });
			const loadTime = await page.evaluate<number>(waitForReady);
			await page.evaluate(settle);
			const loadCpu = cpuTimeOf(pids()) - cpuBefore;
			await page.requestGC();
			const memory = memoryOf(pids());
			const operations = app.operations && (await page.evaluate<Record<string, number>>(runOperations(app.operations)));
			return { loadTime, loadCpu, memory, operations };
		} finally {
			await launched.close();
		}
	};

	return { version, measure, close: async () => {} };
}
