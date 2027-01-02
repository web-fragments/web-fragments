import { build, defineConfig, ViteDevServer, PreviewServer } from 'vite';
import { glob } from 'glob';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { FragmentGateway } from '../../src/gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { throwOnWarnings } from './gateway.utils';

// These scenarios run the gateway in a Service Worker, so the server doesn't run one for them.
const SERVICE_WORKER_SCENARIOS = ['service-worker-gateway', 'service-worker-composition'];
const SERVICE_WORKER_ENTRIES = SERVICE_WORKER_SCENARIOS.map((scenario) => `${scenario}/sw`);

export default defineConfig({
	appType: 'mpa',
	resolve: {
		alias: {
			'web-fragments': new URL('../../src/elements/', import.meta.url).pathname,
		},
	},
	build: {
		outDir: 'node_modules/.playground/dist',
		emptyOutDir: true,
		rollupOptions: {
			input: {
				// create an input map for rollup from all html files in the current directory
				...(await glob('**/*.html', { ignore: 'dist/**' })).reduce<Record<string, string>>((config, path) => {
					// the key will become a filename for the js bundle, so escape all / to _
					const scriptName = path.replaceAll('/', '_');
					config[scriptName] = path;
					return config;
				}, {}),
				// a Service Worker must be served from a stable URL within its scope
				...Object.fromEntries(SERVICE_WORKER_ENTRIES.map((entry) => [entry, `${entry}.ts`])),
			},
			output: {
				entryFileNames: (chunk) =>
					SERVICE_WORKER_ENTRIES.includes(chunk.name) ? '[name].js' : 'assets/[name]-[hash].js',
			},
		},
	},

	server: {
		host: '127.0.0.1',
		headers: {
			'Content-Security-Policy': `
							connect-src 'self';
							object-src 'none'; 
							script-src 'self' 'unsafe-eval' 'unsafe-inline';
							base-uri 'self';`
				.replaceAll('\n', '')
				.replaceAll('  ', ' '),
		},
	},

	preview: { host: '127.0.0.1' },

	plugins: [
		{
			name: 'playground-redirects-middleware',
			configureServer: configurePlaygroundRedirectsMiddleware,
			configurePreviewServer: configurePlaygroundRedirectsMiddleware,
		},
		{
			name: 'playground-third-party-origin',
			configureServer: configureThirdPartyOrigin,
			configurePreviewServer: configureThirdPartyOrigin,
		},
		{
			name: 'web-fragments-middleware',
			configureServer: configureGatewayMiddleware,
			configurePreviewServer: configureGatewayMiddleware,
		},
		{
			name: 'execution-comparison',
			configurePreviewServer: configureExecutionComparison,
		},
		{
			// A smoke test registers the service-worker-gateway scenario's Service Worker as a classic script, to check that
			// the gateway, and the WebAssembly file of its HTML rewriter, still load from a classic bundle.
			name: 'classic-service-worker',
			apply: 'build',
			async closeBundle() {
				await build({
					configFile: false,
					publicDir: false,
					logLevel: 'error',
					// A classic script has no import.meta.url, and no document to resolve asset URLs against, so resolve the
					// WebAssembly file's URL against the Service Worker's own URL. A data: URL won't do: Chromium's Service
					// Workers can't fetch() them, so the file is emitted next to the Service Worker.
					define: { 'import.meta.url': 'self.location.href' },
					experimental: {
						renderBuiltUrl: (filename) => ({
							runtime: `new URL(${JSON.stringify(filename)}, self.location.href).href`,
						}),
					},
					build: {
						outDir: 'node_modules/.playground/dist/service-worker-gateway',
						emptyOutDir: false,
						rollupOptions: {
							input: 'service-worker-gateway/sw.ts',
							output: { format: 'iife', entryFileNames: 'sw-classic.js' },
						},
					},
				});
			},
		},
	],
});

async function configurePlaygroundRedirectsMiddleware(server: ViteDevServer | PreviewServer) {
	server.middlewares.use(function playgroundRedirectMiddleware(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		next: () => void,
	) {
		// ignore the query, such as the marker of reframed's iframe when a bound fragment hard navigates to /baz
		const pathname = req.url?.split('?')[0];
		if (pathname === '/baz/' || pathname === '/baz') {
			req.url = '/baz/index.html';
		}

		// simulate a slow network for requests with a ?delay=<ms> query param
		const delay = Number(new URL(req.url!, 'http://127.0.0.1').searchParams.get('delay'));
		if (delay > 0) {
			setTimeout(next, delay);
			return;
		}
		next();
	});
}

let thirdPartyOrigin = '';

/**
 * Serves the files in public/third-party-origin/ from a second origin, http://localhost:<free port>, for tests that need
 * a cross-origin iframe, such as nested-iframes. Pages get the origin from /third-party-origin. It uses `localhost`,
 * unlike our other servers, because another port of 127.0.0.1 would be the same site as the playground: the two would
 * share cookies, and Chromium could run them in one process, unlike a real third party.
 */
async function configureThirdPartyOrigin(server: ViteDevServer | PreviewServer) {
	const thirdPartyDir = path.resolve(import.meta.dirname, 'public/third-party-origin');
	const thirdPartyServer = http.createServer((req, res) => {
		const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
		// like a typical file host, /download.txt allows simple CORS requests but rejects CORS preflight requests
		if (pathname === '/download.txt') {
			if (req.method === 'OPTIONS') {
				res.writeHead(403).end();
			} else {
				res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' }).end('file contents');
			}
			return;
		}
		const filePath = path.join(thirdPartyDir, path.normalize(pathname.replace(/^\/third-party-origin\//, '/')));
		if (!filePath.startsWith(thirdPartyDir + path.sep) || !fs.existsSync(filePath)) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		fs.createReadStream(filePath).pipe(res);
	});
	await once(thirdPartyServer.listen(0, 'localhost'), 'listening');
	server.httpServer!.once('close', () => thirdPartyServer.close());

	const { port } = thirdPartyServer.address() as AddressInfo;
	thirdPartyOrigin = `http://localhost:${port}`;
	server.middlewares.use(function thirdPartyOriginMiddleware(req, res, next) {
		if (req.url !== '/third-party-origin') return next();
		res.writeHead(200, { 'Content-Type': 'text/plain' }).end(thirdPartyOrigin);
	});
}

/**
 * Serves the fragment of each scenario for _callamity_/run.ts: `vite preview --mode native` as a page of its own,
 * and `--mode minimal-shell` in the same small app shell for every scenario, instead of in the scenario's own.
 */
function configureExecutionComparison({ config, middlewares }: PreviewServer) {
	const { mode } = config;
	if (mode !== 'native' && mode !== 'minimal-shell') return;
	const shell = fs.readFileSync(path.resolve(config.root, config.build.outDir, '_callamity_/index.html'), 'utf8');

	middlewares.use(function executionComparisonMiddleware(req, res, next) {
		const scenario = /^\/([\w-]+)\/(?:app\/redirected)?$/.exec(req.url ?? '')?.[1];
		// requests from the gateway are for the fragment
		if (!scenario || req.headers['sec-fetch-dest'] !== 'document' || req.headers['x-fragment-mode']) return next();
		if (mode === 'native') {
			req.url = `/${scenario}/fragment.html`;
			return next();
		}
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(shell.replace('SCENARIO', scenario));
	});
}

async function configureGatewayMiddleware(server: ViteDevServer | PreviewServer) {
	if (server.config.mode === 'native') return;

	let serverUrl: string;

	// Vite doesn't make it easy to get the server URL.
	// We first need to wait for the server to start, and only then we can compose the URL from the server address.
	server.httpServer!.once('listening', () => {
		const addressInfo = server.httpServer!.address()!;

		if (typeof addressInfo === 'string') {
			serverUrl = addressInfo;
			return;
		}

		const protocol = server.config.server.https ? 'https' : 'http';
		serverUrl = `${protocol}://${addressInfo.address}:${addressInfo.port}`;
	});

	// This URL will be the url of the fragment endpoint, which is the same as the url of the vite server.
	// Since we don't yet know what port we'll start on, this getter enables the fragment gateway to get it later.
	const getServerUrl = () => {
		if (!serverUrl) {
			throw new Error('Vite Server URL not yet available');
		}

		return serverUrl;
	};

	// Construct the middleware and configure it with Vite.
	const fragmentGatewayMiddleware = await getFragmentGatewayMiddleware(getServerUrl);
	server.middlewares.use((req, res, next) => void fragmentGatewayMiddleware(req, res, next));
}

type SlowFragment = { id: string; state: 'held' | 'closed' | 'released'; release: () => void };

/** What the server knows of the last slow response for each id in a url. */
const slowFragments = new Map<string, SlowFragment>();
/** The slow responses that the server still holds, also earlier ones for an id that was requested again. */
const heldSlowFragments = new Set<SlowFragment>();

/** The urls of serveSlowFragment(), and the scenario that they belong to. */
const SLOW_FRAGMENT_URL =
	/^\/(fragment-destruction|destroyed-fragment-scripts|fragment-lifetime)\/slow(-state|-release|-held)?(\?|$)/;

/**
 * fragment-destruction, destroyed-fragment-scripts and fragment-lifetime: a response to the fragment's own fetch that
 * waits until the test releases it, so that the test can remove or move the fragment while it loads, without a race
 * against a timer.
 *
 * - `/<scenario>/slow?id=<id>` sends the first half of the html, and the rest once it's released. With `&hold=headers`
 *   it sends nothing until then, and `&status=<code>` sets the status.
 * - `/<scenario>/slow-state?id=<id>` answers `held`, `released`, or `closed` if the browser gave the request up.
 * - `/<scenario>/slow-release?id=<id>` releases it.
 * - `/<scenario>/slow-held` answers with the ids of all responses that the server still holds, as JSON.
 *
 * `&run=<name>` on the first three tells the responses of one run of the tests from those of a run in another worker,
 * which uses the same ids.
 */
function serveSlowFragment(req: http.IncomingMessage, res: http.ServerResponse): boolean {
	const [, scenario, action] = SLOW_FRAGMENT_URL.exec(req.url ?? '') ?? [];
	if (!scenario) return false;
	const { searchParams } = new URL(req.url!, 'http://127.0.0.1');
	const id = searchParams.get('id') ?? '';
	// the same test runs in several browsers at the same time, with the same ids
	const key = `${searchParams.get('run') ?? ''}/${id}`;
	const slowFragment = slowFragments.get(key);

	if (action === '-held') {
		const ids = [...heldSlowFragments].map((held) => held.id).sort();
		res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(ids));
		return true;
	}
	if (action) {
		if (action === '-release') slowFragment?.release();
		res.writeHead(200, { 'content-type': 'text/plain' }).end(slowFragment?.state ?? 'unknown');
		return true;
	}
	// the hidden iframe of the fragment requests the same url, and gets its document from the gateway
	if (req.headers['x-fragment-mode'] !== 'embedded') return false;

	const headers = { 'content-type': 'text/html; charset=utf-8' };
	const status = Number(searchParams.get('status') ?? 200);
	const holdsHeaders = searchParams.get('hold') === 'headers';
	const [firstHalf, rest] = getSlowFragmentHtml(scenario, id);
	const body = status === 200 ? firstHalf + rest : 'The server of the fragment failed.';
	const entry: SlowFragment = {
		id,
		state: 'held',
		release() {
			if (entry.state !== 'held') return;
			entry.state = 'released';
			heldSlowFragments.delete(entry);
			if (holdsHeaders) res.writeHead(status, headers).end(body);
			else res.end(rest);
		},
	};
	slowFragments.set(key, entry);
	heldSlowFragments.add(entry);
	res.on('close', () => {
		if (entry.state === 'held') entry.state = 'closed';
		heldSlowFragments.delete(entry);
	});
	if (!holdsHeaders) {
		res.writeHead(status, headers);
		res.write(firstHalf);
	}
	return true;
}

/** The html of a slow fragment: what the server sends right away, and what it sends once the test releases it. */
function getSlowFragmentHtml(scenario: string, id: string): [firstHalf: string, rest: string] {
	if (scenario === 'fragment-lifetime') {
		// The scenario's own fragment, cut at its comment. Its scripts are inline and classic, so the file is what Vite
		// serves.
		const html = fs.readFileSync(path.resolve(import.meta.dirname, 'fragment-lifetime/fragment.html'), 'utf8');
		const cut = html.indexOf('<!-- slow:');
		return [html.slice(0, cut), html.slice(cut)];
	}
	// The script blocks the parser, so the fragment preloads what follows it as soon as it arrives.
	const firstHalf =
		'<!doctype html><title>slow fragment</title><h2>loading</h2>' +
		`<script src="/${scenario}/blocking.js"></script><p>after the script</p>`;
	// The script tells the app shell of destroyed-fragment-scripts which realm it ran in.
	const lateScript =
		`parent.__runs?.push(${JSON.stringify(`${id} late script: `)} + ` +
		`(window === parent ? 'host realm' : 'fragment realm'))`;
	const rest =
		`<img src="/favicon.ico?late=${encodeURIComponent(id)}" alt="">` + `<script>${lateScript}</script><h2>loaded</h2>`;
	return [firstHalf, rest];
}

/** The html of the fragments of streamed-pierced-scripts, by the id of the test. */
const streamedHtml = new Map<string, PassThrough>();

/**
 * streamed-pierced-scripts: the test sends the html of the fragment in parts, whenever it wants to.
 *
 * - `/streamed-pierced-scripts/…?test=<id>` is the page, and the html of the fragment in it.
 * - `POST /streamed-pierced-scripts/send?test=<id>` adds its body to that html.
 * - `POST /streamed-pierced-scripts/end?test=<id>` ends it.
 */
function serveStreamedFragment(req: http.IncomingMessage, res: http.ServerResponse): boolean {
	const { pathname, searchParams } = new URL(req.url!, 'http://127.0.0.1');
	const id = searchParams.get('test');
	if (!pathname.startsWith('/streamed-pierced-scripts/') || !id) return false;
	const html = streamedHtml.get(id) ?? new PassThrough();
	streamedHtml.set(id, html);

	if (req.method === 'POST') {
		if (pathname.endsWith('/end')) {
			html.end();
			streamedHtml.delete(id);
		} else {
			req.pipe(html, { end: false });
		}
		req.resume().on('end', () => res.end());
		return true;
	}
	// the page and the document of the fragment's iframe come from the gateway
	if (req.headers['x-fragment-mode'] !== 'embedded') return false;
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
	res.flushHeaders();
	html.pipe(res);
	return true;
}

async function getFragmentGatewayMiddleware(getServerUrl: () => string) {
	const fragmentGateway = new FragmentGateway();
	// directories that start with an underscore, such as _callamity_, aren't scenarios
	(await glob('**/', { ignore: ['_*/**', 'dist/**', 'public/**', 'node_modules/**'] })).forEach((appDir) => {
		// ignore current dir
		if (appDir === '.') return;

		// registered below without pages, for a test that validates we don't infinitely recurse when the gateway doesn't
		// serve a fragment's page
		if (appDir === 'fragment-infinite-recursion-breaker') return;
		if (SERVICE_WORKER_SCENARIOS.includes(appDir)) return;

		const name = path.basename(appDir);
		const fragmentId = `test.${name}`;

		console.log(`Registering fragment: ${fragmentId}`);
		const fragmentConfig: FragmentConfig = {
			fragmentId,
			piercing: process.env.PIERCING === 'false' ? false : true,
			routes: { navigations: [`/${name}/:_*`], assets: [`/${name}/:_*`] },
			get endpoint() {
				return getServerUrl();
			},
		};

		// fragment specific config
		switch (name) {
			case 'fragment-x-frame-options-deny':
				fragmentConfig.fragmentRealmHeaders = { 'X-Frame-Options': 'deny' };
				break;
			case 'fragment-redirects':
				// only the fragment's "app" is a fragment route, so that /fragment-redirects/ is served by the app shell
				fragmentConfig.routes = {
					navigations: ['/fragment-redirects/app/:_*'],
					assets: ['/fragment-redirects/app/:_*'],
				};
				break;
			case 'nested-iframes':
			case 'nested-iframes-portaled':
			case 'pierced-nested-iframe-order':
				fragmentConfig.exportNamedIframes = true;
				break;
			case 'fragment-csp':
				fragmentConfig.fragmentRealmHeaders = {
					'Content-Security-Policy': `
							connect-src 'self';
							object-src 'none'; 
							script-src 'self' 'unsafe-inline';
							base-uri 'self';`
						.replaceAll('\n', '')
						.replaceAll('  ', ' '),
				};
				break;
		}

		throwOnWarnings(() => fragmentGateway.registerFragment(fragmentConfig));
	});

	// Pages that show a fragment a second time, under another fragment-id. Every fragment-id of a page has to be
	// registered (specs/request-routing.md, rule 9), so these register the same app again, after the first one, which
	// keeps the page loads.
	const secondIds: Record<string, string> = {
		'test.script-isolation2': 'script-isolation',
		'test.script-isolation3': 'script-isolation',
		'test.web-components2': 'web-components',
		'test.unbound': 'location-and-history',
		'test.recommendations': 'fragment-load-events',
	};
	for (let i = 2; i <= 9; i++) secondIds[`test.fragment-creation${i}`] = 'fragment-creation';
	// the "add fragment" button of fragment-destruction creates test.fragment-destruction1, 2 and so on; its test adds 10
	for (let i = 1; i <= 10; i++) secondIds[`test.fragment-destruction${i}`] = 'fragment-destruction';
	// The fragment is registered, but serves no pages, so its soft navigation and its reframed iframe get the app shell's page,
	// which reframed has to detect
	fragmentGateway.registerFragment({
		fragmentId: 'test.fragment-infinite-recursion-breaker',
		routes: {},
		get endpoint() {
			return getServerUrl();
		},
	});

	for (const [fragmentId, appDir] of Object.entries(secondIds)) {
		fragmentGateway.registerFragment({
			fragmentId,
			piercing: process.env.PIERCING === 'false' ? false : true,
			routes: { navigations: [`/${appDir}/:_*`], assets: [`/${appDir}/:_*`] },
			get endpoint() {
				return getServerUrl();
			},
		});
	}

	const fragmentGatewayMiddleware = getNodeMiddleware(fragmentGateway, { mode: 'development' });

	/** streamed-nested-iframe: functions that send the rest of a response, by the query string of its page */
	const continueStream = new Map<string, () => void>();

	/**
	 * Middleware to handle requests for fragments in Vite.
	 */
	return function fragmentViteMiddleware(req: http.IncomingMessage, res: http.ServerResponse, next: () => void) {
		// fragment-load-events: a response to the fragment's own fetch that the server cuts off midway, as when the
		// connection is lost
		if (req.url === '/fragment-load-events/fragment?widget=cut-off' && !req.headers['x-forwarded-host']) {
			if (req.headers['x-fragment-mode'] === 'embedded') {
				res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
				res.write('<!doctype html><title>cut off</title><h2>Recommended for you</h2><p>The first of many');
				setTimeout(() => res.destroy(), 100);
				return;
			}
		}

		if (serveSlowFragment(req, res) || serveStreamedFragment(req, res)) return;

		// If the request is from the gateway middleware then bypass the gateway middleware and serve the request from Vite directly.
		// There isn't conclusive way to identify requests from the gateway, but this combo should do for now.

		if (req.headers['x-fragment-mode'] && req.headers['x-forwarded-host']) {
			// the fragment-redirects and service-worker-gateway fragments respond to these paths with a redirect
			const redirects: Record<string, string> = {
				'/fragment-redirects/app/redirect-in': '/fragment-redirects/app/redirected',
				'/fragment-redirects/app/redirect-out': '/fragment-redirects/?out',
				'/service-worker-gateway/redirect-in': '/service-worker-gateway/redirected',
			};
			if (req.url && redirects[req.url]) {
				res.writeHead(302, { Location: redirects[req.url] });
				res.end();
				return;
			}
			if (req.url === '/service-worker-gateway/echo') {
				res.setHeader('content-type', req.headers['content-type'] ?? 'text/plain');
				req.pipe(res);
				return;
			}
			if (req.url === '/fragment-errors/') {
				// this fragment always fails, with an error page of its own
				res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
				res.end('<!doctype html><html><body><h2>No such cart</h2></body></html>');
				return;
			}
			// The streamed-nested-iframe fragment streams the rest of its html only once the test requests /continue, with the
			// same query string as the page.
			const [streamedPath, streamId] = req.url?.split('?') ?? [];
			if (streamedPath === '/streamed-nested-iframe/') {
				const [start, rest] = fs
					.readFileSync(path.resolve(import.meta.dirname, 'streamed-nested-iframe/fragment.html'), 'utf-8')
					.split('<!-- the rest streams in later -->');
				res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
				res.write(start);
				continueStream.set(streamId, () => res.end(rest));
				return;
			}
			if (streamedPath === '/streamed-nested-iframe/continue') {
				continueStream.get(streamId)?.();
				continueStream.delete(streamId);
				res.end();
				return;
			}

			if (req.url === '/fragment-redirects/app/redirected') {
				req.url = '/fragment-redirects/fragment.html';
			}
			if (req.url === '/service-worker-gateway/redirected') {
				req.url = '/service-worker-gateway/fragment.html';
			}
			if (req.url?.startsWith('/service-worker-gateway/')) {
				// reserved for the gateway, which must drop them, see dropReservedHeaders() in web.ts
				res.setHeader('x-web-fragment-id', 'spoofed');
				res.setHeader('x-web-fragment-foo', 'from the fragment endpoint');
			}

			// the fragment-request-tagging fragment's download url redirects to another origin, like a file host
			if (req.url?.startsWith('/fragment-request-tagging/download')) {
				res.writeHead(302, { Location: `${thirdPartyOrigin}/download.txt` });
				res.end();
				return;
			}

			// the fragment-request-tagging fragment's api echoes the request headers that reached the fragment endpoint
			// /api/echo is outside the fragment's routes, like an api that the fragment calls with a path of its own server;
			// only the fragment's own calls reach it, see specs/request-routing.md
			if (req.url === '/fragment-request-tagging/echo' || req.url === '/api/echo') {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(req.headers));
				return;
			}

			if (req.url?.endsWith('/')) {
				req.url = req.url + 'fragment.html';
			}
			// nested-iframes-portaled and nested-iframes-not-exported reuse the fragment of nested-iframes
			if (
				req.url === '/nested-iframes-portaled/fragment.html' ||
				req.url === '/nested-iframes-not-exported/fragment.html'
			) {
				req.url = '/nested-iframes/fragment.html';
			}
			// both app shells of early-start show the same fragment
			if (req.url === '/early-start/end-of-body.html') {
				req.url = '/early-start/fragment.html';
			}
			// zone-js-host-injected-client reuses the fragment of zone-js-host
			if (req.url === '/zone-js-host-injected-client/fragment.html') {
				req.url = '/zone-js-host/fragment.html';
			}
			return next();
		}

		// If the request is coming straight from the browser, then service it via the gateway.
		return fragmentGatewayMiddleware(req, res, next);
	};
}
