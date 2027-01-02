import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { build } from 'vite';
import { FragmentGateway, type FragmentConfig } from '../../../src/gateway';
import { getNodeMiddleware } from '../../../src/gateway/middleware/node';
import { throwOnWarnings } from '../gateway.utils';
import type { CaseFile, CaseGroup, Origins, ScriptCase } from './types';

const BASE_PATH = '/script-execution/';
const CHUNK_DELAY = 50;
/** How long the rest of a page waits for a script of the page to ask for it, see `ScriptCase.html`. */
const MAX_WAIT = 1000;

const contentTypes: Record<string, string> = {
	css: 'text/css',
	html: 'text/html; charset=utf-8',
	js: 'text/javascript; charset=utf-8',
	json: 'application/json',
	mjs: 'text/javascript; charset=utf-8',
	svg: 'image/svg+xml',
	txt: 'text/plain; charset=utf-8',
	wasm: 'application/wasm',
	xhtml: 'application/xhtml+xml',
	xml: 'text/xml',
};

/**
 * Starts one server for each mode in which the matrix loads its pages. A page has the same path on each of them, so that
 * relative URLs and `location.pathname` are the same too. The pages are sent as they are, because Vite would bundle and
 * move their scripts.
 *
 * @returns the origin for each mode, and a function that closes the servers
 */
export async function startScriptExecutionServers(groups: CaseGroup[]): Promise<{ origins: Origins; close(): void }> {
	const cases = new Map<string, ScriptCase>(groups.flatMap(({ cases }) => cases.map((c) => [c.id, c])));
	const libraryFiles = await buildLibrary();

	const standalone = await listen((req, res) => void serveCase(cases, req, res));

	const startHost = async (piercing: boolean) => {
		const gateway = new FragmentGateway();
		for (const { id, fragmentRealmHeaders, nestedIframeLoadTimeout } of cases.values()) {
			const fragment: FragmentConfig = {
				fragmentId: `test.${id}`,
				piercing,
				routes: { navigations: [`${BASE_PATH}${id}/:_*`], assets: [`${BASE_PATH}${id}/:_*`] },
				endpoint: standalone.origin,
				fragmentRealmHeaders,
				nestedIframeLoadTimeout,
			};
			throwOnWarnings(() => gateway.registerFragment(fragment));
		}
		const gatewayMiddleware = getNodeMiddleware(gateway);

		return listen((req, res) => {
			delete req.headers['accept-encoding'];
			const { pathname } = new URL(req.url!, 'http://127.0.0.1');
			const libraryFile = libraryFiles.get(pathname);
			if (libraryFile !== undefined) {
				res.writeHead(200, { 'content-type': contentTypes.js, 'cache-control': 'max-age=3600' }).end(libraryFile);
				return;
			}
			void gatewayMiddleware(req, res, () => {
				const id = pathname.slice(BASE_PATH.length, -1);
				if (!cases.has(id)) return void res.writeHead(404).end();
				res.writeHead(200, { 'content-type': contentTypes.html }).end(appShell(`test.${id}`));
			});
		});
	};

	const pierced = await startHost(true);
	const fetched = await startHost(false);

	return {
		origins: { standalone: standalone.origin, pierced: pierced.origin, fetched: fetched.origin },
		close: () => [standalone, pierced, fetched].forEach(({ server }) => server.close()),
	};
}

const appShell = (fragmentId: string) => `<!doctype html>
<html>
	<head>
		<title>app shell</title>
	</head>
	<body>
		<web-fragment fragment-id="${fragmentId}"></web-fragment>
		<script type="module">
			import { initializeWebFragments } from '/web-fragments/elements.js';
			initializeWebFragments();
		</script>
	</body>
</html>`;

async function buildLibrary(): Promise<Map<string, string>> {
	const output = await build({
		configFile: false,
		logLevel: 'error',
		build: {
			write: false,
			minify: false,
			lib: {
				entry: { elements: new URL('../../../src/elements/index.ts', import.meta.url).pathname },
				formats: ['es'],
			},
		},
	});
	const files = new Map<string, string>();
	for (const { output: chunks } of [output].flat() as {
		output: { type: string; fileName: string; code: string }[];
	}[]) {
		for (const chunk of chunks) if (chunk.type === 'chunk') files.set(`/web-fragments/${chunk.fileName}`, chunk.code);
	}
	return files;
}

async function listen(handler: http.RequestListener) {
	const server = http.createServer(handler);
	// on all addresses, so that both 127.0.0.1 and `localhost`, the other origin, get here
	await once(server.listen(0), 'listening');
	return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function serveCase(cases: Map<string, ScriptCase>, req: http.IncomingMessage, res: http.ServerResponse) {
	const { pathname } = new URL(req.url!, 'http://127.0.0.1');
	const { port } = req.socket.address() as AddressInfo;
	// `localhost` because the other origin has to be another site, which 127.0.0.1 with another port isn't
	const fillIn = (text: string) => text.replaceAll('{{cross-origin}}', `http://localhost:${port}`);
	const [id, ...rest] = pathname.slice(BASE_PATH.length).split('/');
	const testCase = pathname.startsWith(BASE_PATH) ? cases.get(id) : undefined;
	const fileName = rest.join('/');

	if (testCase && fileName === '') {
		res.writeHead(200, { 'content-type': contentTypes.html, ...testCase.headers });
		let waited = 'in time';
		for (const part of fillIn(testCase.html).split(/(<!--(?:flush|wait-for:.*?)-->)/)) {
			const awaited = /^<!--wait-for:(.*)-->$/.exec(part)?.[1];
			if (awaited) {
				if (!(await isFetched(`${id}/${awaited}`))) waited = 'too late';
			} else if (part === '<!--flush-->') {
				await sleep(CHUNK_DELAY);
			} else {
				res.write(part.replaceAll('{{waited}}', waited));
			}
		}
		res.end();
		return;
	}

	const waiting = waitingPages.get(`${id}/${fileName}`);
	if (waiting) {
		waiting.forEach((resolve) => resolve(true));
		res.writeHead(200, { 'content-type': contentTypes.txt, 'cache-control': 'no-store' }).end();
		return;
	}

	const fileOrBody = testCase?.files?.[fileName];
	if (fileOrBody === undefined) {
		res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
		return;
	}
	const file: CaseFile =
		typeof fileOrBody === 'string'
			? { body: fileOrBody }
			: typeof fileOrBody === 'function'
				? fileOrBody({ headers: req.headers, url: new URL(req.url!, 'http://127.0.0.1') })
				: fileOrBody;
	if (file.delay) await sleep(file.delay);
	res.writeHead(file.status ?? 200, {
		'content-type': contentTypes[fileName.split('.').pop()!] ?? 'application/octet-stream',
		'cache-control': 'max-age=60',
		...file.headers,
	});
	res.end(typeof file.body === 'string' ? fillIn(file.body) : file.body);
}

/** Ends the wait of the pages whose rest waits for a file to be fetched, by the path of the file. */
const waitingPages = new Map<string, Set<(isFetched: boolean) => void>>();

/** @returns whether a page fetches the file within a second */
async function isFetched(file: string): Promise<boolean> {
	const waiting = waitingPages.get(file) ?? new Set();
	waitingPages.set(file, waiting);
	const { promise, resolve } = Promise.withResolvers<boolean>();
	waiting.add(resolve);
	const timeout = setTimeout(resolve, MAX_WAIT, false);
	const result = await promise;
	clearTimeout(timeout);
	waiting.delete(resolve);
	if (!waiting.size) waitingPages.delete(file);
	return result;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
