import { fragmentServers } from './fragment-servers';

/**
 * Checks that the fragments' servers work, and prints where the hosts run, so you can open them while the tests run.
 */
export default async function globalSetup() {
	await Promise.all(fragmentServers.map(checkFragmentServer));

	for (const variable of [
		'PIERCED_REACT_DEV_URL',
		'PIERCED_REACT_PREVIEW_URL',
		'NETLIFY_URL',
		'EXPRESS_URL',
		'CONNECT_URL',
		'ANGULAR_DEV_URL',
		'ANGULAR_URL',
		'LIVE_CHAT_WORKER_URL',
		'LIVE_CHAT_NODE_URL',
	]) {
		console.log(`${variable}: ${process.env[variable]}`);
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
