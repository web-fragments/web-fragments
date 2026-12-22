import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

/** An app that the benchmark loads standalone and as a fragment. */
export type App = {
	id: string;
	title: string;
	path: string;
	/** Route patterns of the app's page and assets */
	routePatterns: string[];
	/** The element that shows that the app is interactive */
	readySelector: string;
	/** The text the element has once the app is interactive, if the element is there before */
	readyText?: string;
	/** The sample fragment to run. The table app has none, the benchmark builds it itself. */
	sample?: { filter: string; command: string };
	/** The buttons to click, in order, to measure the app while it runs */
	operations?: string[];
};

export const apps: App[] = [
	{
		id: 'table',
		title: 'React table, 1000 rows',
		path: '/table/',
		routePatterns: ['/table/:_*'],
		readySelector: 'main[data-ready]',
		operations: ['replace', 'update', 'select', 'swap', 'remove', 'append', 'clear'],
	},
	{
		id: 'react-router',
		title: 'React Router sample',
		path: '/rr-page',
		routePatterns: ['/rr-page/:_*', '/_fragment/react-router/:_*'],
		readySelector: '.counter[data-hydrated]',
		sample: { filter: 'pierced-react___react-router-fragment', command: 'preview' },
	},
	{
		id: 'qwik-v2',
		title: 'Qwik 2 sample',
		path: '/qwik-v2-page/',
		routePatterns: ['/qwik-v2-page/:_*', '/_fragment/qwik-v2/:_*'],
		readySelector: '.counter span',
		readyText: '50',
		sample: { filter: 'pierced-react___qwik-v2-fragment', command: 'serve' },
	},
	{
		id: 'angular-v21',
		title: 'Angular 21 sample',
		path: '/angular-v21-page',
		routePatterns: ['/angular-v21-page/:_*', '/__wf/dev.web-fragments.samples.angular-v21/:_*'],
		readySelector: '.counter[data-hydrated]',
		sample: { filter: 'angular___angular-v21-fragment', command: 'start' },
	},
];

/** Starts the server of a sample fragment, and returns its URL and a function that stops it. */
export async function startSample({ filter, command }: NonNullable<App['sample']>) {
	// detached, so that the whole process group can be stopped: pnpm starts the server as a child process
	const child = spawn('pnpm', ['--filter', filter, command], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
	const stop = () => {
		try {
			process.kill(-child.pid!);
		} catch {}
	};
	process.once('exit', stop);

	let output = '';
	const url = await new Promise<string>((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error(`${filter} didn't start within 60s:\n${output}`)), 60_000);
		const read = (chunk: Buffer) => {
			output += chunk;
			// in CI, Vite puts color codes inside the URL
			const url = stripVTControlCharacters(output).match(
				/(?:Local:|Ready on|running at)\s+(http:\/\/localhost:\d+)/,
			)?.[1];
			if (!url) return;
			clearTimeout(timeout);
			resolve(url);
		};
		child.stdout.on('data', read);
		child.stderr.on('data', read);
		child.once('exit', (code) => reject(new Error(`${filter} exited with ${code}:\n${output}`)));
	});
	return { url, stop };
}
