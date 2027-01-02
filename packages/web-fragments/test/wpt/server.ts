import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type InlineConfig, type Rolldown } from 'vite';
import { sendWithPipes } from './pipes.ts';
import { wptRoot } from './suite.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');
// each run has its own, so that several can run at the same time
const outDir = path.join(import.meta.dirname, `node_modules/.wpt/${process.pid}`);

const contentTypes: Record<string, string> = {
	css: 'text/css',
	htm: 'text/html; charset=utf-8',
	html: 'text/html; charset=utf-8',
	idl: 'text/plain',
	js: 'text/javascript; charset=utf-8',
	json: 'application/json',
	mjs: 'text/javascript; charset=utf-8',
	png: 'image/png',
	svg: 'image/svg+xml',
	txt: 'text/plain',
	xht: 'application/xhtml+xml',
	xhtml: 'application/xhtml+xml',
	xml: 'text/xml',
};

/** Starts what a result is sent with, in the browser's console. */
export const resultPrefix = 'wpt-result:';

/**
 * How long a page can take, in milliseconds. That's less than the 10 seconds (60 for long tests) of web-platform-tests,
 * because hundreds of tests time out as a fragment.
 */
export const timeouts = { normal: 5_000, long: 10_000 };

/**
 * Replaces web-platform-tests' own `testharnessreport.js`, which is the file that each environment that runs the tests
 * is meant to replace. It logs the results of the page, together with the url it was loaded from: tests load other test
 * pages in iframes, and those report too.
 *
 * It ends the page itself when it takes too long. testharness.js could do that with `timeout_multiplier`, but that would
 * also shorten the time that tests wait for something to happen.
 *
 * testharness.js tells the parent and the opener of the page how the tests are doing. A test page has no parent, but a
 * fragment does (https://github.com/web-fragments/web-fragments/issues/231), and would get these messages back in its own
 * `message` listeners. Tests about `window.parent` measure that gap; it shouldn't get in the way of all the others.
 */
const testHarnessReport = `{
	const url = location.pathname + location.search;
	const log = console.debug.bind(console);
	const isLong = document.querySelector('meta[name="timeout"][content="long"]') !== null;
	setup({ output: false, explicit_timeout: true });
	if (window.frameElement?.name === 'wf:test.wpt' && !top.opener) setup({ message_events: [] });
	setTimeout(timeout, isLong ? ${timeouts.long} : ${timeouts.normal});
	add_completion_callback((tests, { status, message }) => {
		const subtests = tests.map((test) => [test.name, test.status, (test.message ?? '').slice(0, 300)]);
		log(${JSON.stringify(resultPrefix)} + JSON.stringify({ url, status, message, subtests }));
	});
}
`;

/**
 * Returns the page that web-platform-tests' server generates for a test that is only a script: `example.window.html` for
 * `example.window.js`, and `example.any.html` for `example.any.js`, which can run in a worker too.
 */
function generatedPage(pathname: string): string | undefined {
	const [, name, kind] = pathname.match(/^(.*)\.(window|any)\.html$/) ?? [];
	const script = `${name}.${kind}.js`;
	if (!name || !existsSync(path.join(wptRoot, script))) return undefined;

	const meta = [...readFileSync(path.join(wptRoot, script), 'utf8').matchAll(/^\/\/ META: (\w+)=(.*)$/gm)];
	const values = (key: string) => meta.filter(([, name]) => name === key).map(([, , value]) => value.trim());
	return [
		'<!doctype html>',
		'<meta charset="utf-8">',
		...values('title').map((title) => `<title>${title}</title>`),
		...values('timeout').map((timeout) => `<meta name="timeout" content="${timeout}">`),
		...(kind === 'any'
			? ['<script>self.GLOBAL = { isWindow: () => true, isWorker: () => false, isShadowRealm: () => false };</script>']
			: []),
		'<script src="/resources/testharness.js"></script>',
		'<script src="/resources/testharnessreport.js"></script>',
		...values('script').map((source) => `<script src="${source}"></script>`),
		'<div id="log"></div>',
		`<script src="${script}"></script>`,
		'',
	].join('\n');
}

/** Files that a test asked for and that aren't checked out. Some are missing on purpose. */
export const missingFiles = new Set<string>();

async function serveFile(request: http.IncomingMessage, response: http.ServerResponse) {
	const url = new URL(request.url!, 'http://localhost');
	const pathname = decodeURIComponent(url.pathname);
	const send = (type: string, body: string | Buffer, headers: http.OutgoingHttpHeaders = {}) =>
		sendWithPipes(url, response, {
			status: 200,
			headers: { 'content-type': contentTypes[type] ?? 'application/octet-stream', ...headers },
			body: Buffer.from(body),
		});

	if (pathname === '/resources/testharnessreport.js') return send('js', testHarnessReport);

	// the server of web-platform-tests serves this file from another path
	const file = path.join(
		wptRoot,
		pathname === '/resources/WebIDLParser.js' ? 'resources/webidl2/lib/webidl2.js' : pathname,
	);
	if (!file.startsWith(wptRoot)) return response.writeHead(403).end();
	if (statSync(file, { throwIfNoEntry: false })?.isFile()) {
		const headers: http.OutgoingHttpHeaders = {};
		if (existsSync(`${file}.headers`)) {
			for (const line of readFileSync(`${file}.headers`, 'utf8').split('\n')) {
				const [, name, value] = line.match(/^([^:]+):(.*)$/) ?? [];
				if (name) headers[name.trim().toLowerCase()] = value.trim();
			}
		}
		return send(path.extname(file).slice(1), readFileSync(file), headers);
	}
	const page = generatedPage(pathname);
	if (page) return send('html', page);

	missingFiles.add(pathname);
	response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
}

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => unknown;

async function listen(handler: Handler): Promise<string> {
	const respond = async (request: http.IncomingMessage, response: http.ServerResponse) => {
		try {
			await handler(request, response);
		} catch {
			// such as a url that can't be decoded
			response.destroy();
		}
	};
	const server = http.createServer((request, response) => void respond(request, response));
	server.unref();
	// Our other servers use 127.0.0.1, but some tests put `www.` or `www1.` before the host of the page, to get another
	// origin. That works with www.localhost, but www.127.0.0.1 isn't a valid host.
	await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
	return `http://localhost:${(server.address() as AddressInfo).port}`;
}

async function bundle(config: InlineConfig): Promise<Map<string, string>> {
	const result = (await build({ configFile: false, logLevel: 'warn', root: packageRoot, ...config })) as
		| Rolldown.RolldownOutput
		| Rolldown.RolldownOutput[];
	const { output } = Array.isArray(result) ? result[0] : result;
	return new Map(output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file.code]] : [])));
}

/** Serves the tests as they are, like the server of web-platform-tests does. */
export function serveTests() {
	return listen(serveFile);
}

/**
 * Serves every test as a fragment, in an app shell that contains nothing else. Web Fragments is built from its source.
 *
 * @param endpoint where the tests are served, which is the fragment's own server
 */
export async function serveFragments(endpoint: string, { piercing }: { piercing: boolean }) {
	const client = await bundle({
		build: {
			write: false,
			minify: false,
			rolldownOptions: {
				input: 'src/elements/index.ts',
				preserveEntrySignatures: 'strict',
				output: { entryFileNames: 'elements.js' },
			},
		},
	});
	mkdirSync(outDir, { recursive: true });
	await bundle({
		build: {
			ssr: true,
			outDir,
			emptyOutDir: true,
			rolldownOptions: {
				input: { gateway: 'src/gateway/index.ts', node: 'src/gateway/middleware/node.ts' },
				output: { entryFileNames: '[name].mjs' },
			},
		},
	});
	const load = (name: string) => import(pathToFileURL(path.join(outDir, name)).href);
	const { FragmentGateway }: typeof import('../../src/gateway/index.ts') = await load('gateway.mjs');
	const { getNodeMiddleware }: typeof import('../../src/gateway/middleware/node.ts') = await load('node.mjs');
	rmSync(outDir, { recursive: true });

	const gateway = new FragmentGateway();
	// The fragment serves every file of the suite at its own path, so it needs an assets pattern that matches every path,
	// which `routes` doesn't allow (specs/request-routing.md). The deprecated routePatterns still does, until 1.0, when
	// the suite's files have to move to the fragment's directory.
	gateway.registerFragment({ fragmentId: 'test.wpt', piercing, routePatterns: ['/:_*'], endpoint });
	const middleware = getNodeMiddleware(gateway);
	const appShell = `<!doctype html>
<html>
	<head>
		<title>App shell</title>
		<style>body { margin: 0 }</style>
	</head>
	<body>
		<web-fragment fragment-id="test.wpt"></web-fragment>
		<script type="module">
			import { initializeWebFragments } from '/__host/elements.js';
			initializeWebFragments();
		</script>
	</body>
</html>`;

	return listen((request, response) => {
		const file = client.get(request.url!.replace('/__host/', ''));
		if (file) return response.writeHead(200, { 'content-type': contentTypes.js }).end(file);
		return middleware(request, response, () =>
			response.writeHead(200, { 'content-type': contentTypes.html }).end(appShell),
		);
	});
}

/** Returns a script that patches a page like the page that contains fragments, but adds no fragment to it. */
export async function buildHostPatches(): Promise<string> {
	const [code] = (
		await bundle({
			build: {
				write: false,
				minify: false,
				lib: {
					entry: 'src/elements/reframed/main-patches.ts',
					formats: ['iife'],
					name: 'patches',
					fileName: 'patches',
				},
			},
		})
	).values();
	return `if (window === window.top) { ${code}\npatches.initializeMainContext(true); }`;
}
