import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

/**
 * Starts Chromium and controls it with the Chrome DevTools Protocol directly. Playwright would distort the results: it
 * adds a JavaScript context of its own to every frame, and so also to the hidden iframe that a fragment's scripts run in.
 */
export async function launchChromium() {
	const profile = mkdtempSync(path.join(tmpdir(), 'wf-benchmark-'));
	const child = spawn(
		chromium.executablePath(),
		[
			'--headless=new',
			'--remote-debugging-port=0',
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--no-sandbox',
			'--disable-extensions',
			'--disable-component-update',
			'--disable-background-networking',
			'--disable-background-timer-throttling',
			'--disable-renderer-backgrounding',
			'--disable-backgrounding-occluded-windows',
			'--disable-field-trial-config',
			'--password-store=basic',
			'--use-mock-keychain',
			'about:blank',
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] },
	);
	const kill = () => child.kill('SIGKILL');
	process.once('exit', kill);

	let output = '';
	const url = await new Promise<string>((resolve, reject) => {
		child.stderr.on('data', (chunk) => {
			output += chunk;
			const url = output.match(/DevTools listening on (ws:\S+)/)?.[1];
			if (url) resolve(url);
		});
		child.once('exit', (code) => reject(new Error(`Chromium exited with ${code}:\n${output}`)));
	});

	const socket = new WebSocket(url);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	let lastId = 0;
	const pending = new Map<number, { resolve(result: any): void; reject(error: Error): void }>();
	socket.addEventListener('message', ({ data }) => {
		const { id, result, error } = JSON.parse(data);
		if (error) pending.get(id)?.reject(new Error(error.message));
		else pending.get(id)?.resolve(result);
		pending.delete(id);
	});
	const send = (method: string, params: object = {}, sessionId?: string) =>
		new Promise<any>((resolve, reject) => {
			const id = ++lastId;
			pending.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params, sessionId }));
		});

	return {
		version: ((await send('Browser.getVersion')) as { product: string }).product,

		/** Opens a page in a new profile, so with an empty cache and a renderer process of its own. */
		async newPage() {
			const { browserContextId } = await send('Target.createBrowserContext');
			const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
			const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
			const page = (method: string, params?: object) => send(method, params, sessionId);
			return {
				send: page,
				/** Evaluates an expression in the page, and returns its value. Waits for a promise. */
				async evaluate(expression: string) {
					const { result, exceptionDetails } = await page('Runtime.evaluate', {
						expression,
						awaitPromise: true,
						returnByValue: true,
					});
					if (exceptionDetails) {
						throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
					}
					return result.value;
				},
				close: () => send('Target.disposeBrowserContext', { browserContextId }),
			};
		},

		async close() {
			const exited = new Promise((resolve) => child.once('exit', resolve));
			kill();
			await exited;
			process.off('exit', kill);
			rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
		},
	};
}
