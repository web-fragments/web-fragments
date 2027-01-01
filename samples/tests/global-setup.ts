import { globSync, readFileSync } from 'node:fs';
import { FragmentGateway } from '../../packages/web-fragments/src/gateway/fragment-gateway';
import { fragmentServers } from './fragment-servers';

/**
 * Checks that the fragments' servers work, and prints where the hosts run, so you can open them while the tests run.
 */
export default async function globalSetup() {
	checkFragmentIds();
	await Promise.all(fragmentServers.map(checkFragmentServer));

	for (const variable of [
		'PIERCED_REACT_DEV_URL',
		'PIERCED_REACT_PREVIEW_URL',
		'NETLIFY_URL',
		'EXPRESS_URL',
		'CONNECT_URL',
		'ANGULAR_DEV_URL',
		'ANGULAR_URL',
	]) {
		console.log(`${variable}: ${process.env[variable]}`);
	}
}

/**
 * Throws if a sample uses a fragment id that the gateway warns about, such as one without a domain. The hosts only log
 * the warning, some of them in another process, so the tests wouldn't notice it.
 */
function checkFragmentIds() {
	const { warn } = console;
	const files = globSync('../*/{*.ts,{app,src,worker}/**/*.ts}', { cwd: import.meta.dirname });
	for (const file of files.filter((file) => !file.startsWith('../tests/'))) {
		const source = readFileSync(new URL(file, import.meta.url), 'utf-8');
		for (const [, fragmentId] of source.matchAll(/fragmentId: '([^']*)'/g)) {
			console.warn = (message: string) => {
				throw new Error(`samples/${file.replace('../', '')}: ${message}`);
			};
			try {
				new FragmentGateway().registerFragment({ fragmentId, routePatterns: [], endpoint: 'https://example.com' });
			} finally {
				console.warn = warn;
			}
		}
	}
}

/**
 * Throws if a fragment's server doesn't answer with the fragment. The hosts show a fallback for such a fragment, so
 * otherwise all of its tests would fail without a hint at the server.
 */
async function checkFragmentServer({ filter, urlVariable, page, text }: (typeof fragmentServers)[number]) {
	const url = `${process.env[urlVariable]}${page}`;
	const fail = (problem: string, cause?: unknown) =>
		new Error(`The server of ${filter} doesn't work: ${url} ${problem}`, { cause });
	let response: Response;
	let html: string;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
		html = await response.text();
	} catch (error) {
		const { cause, message } = error as Error & { cause?: { code?: string } };
		throw fail(`didn't send a complete answer (${cause?.code ?? message})`, error);
	}
	if (!response.ok) throw fail(`answered with status ${response.status}: ${html.slice(0, 500)}`);
	if (!html.includes(text))
		throw fail(`answered without "${text}", so it may be another server: ${html.slice(0, 500)}`);
}
