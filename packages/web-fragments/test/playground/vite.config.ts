import { build, defineConfig, ViteDevServer, PreviewServer } from 'vite';
import { glob } from 'glob';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { FragmentGateway } from '../../src/gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { handleRequest, handleUpgrade, startFragmentServer } from './request-tagging-path/server';

// These scenarios run the gateway in a Service Worker, so the server doesn't run one for them.
const SERVICE_WORKER_SCENARIOS = [
	'service-worker-gateway',
	'service-worker-composition',
	'service-worker-request-tagging',
];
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

async function configureGatewayMiddleware(server: ViteDevServer | PreviewServer) {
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
	// The fragments of the request-tagging-path scenario have servers of their own.
	const requestTaggingServers: Record<string, string> = {
		'request-tagging-path': await startFragmentServer('request-tagging-path', server.httpServer!),
		'request-tagging-query': await startFragmentServer('request-tagging-query', server.httpServer!),
	};
	const serviceWorkerFragmentServer = await startFragmentServer('service-worker-request-tagging', server.httpServer!);
	server.middlewares.use((req, res, next) => {
		if (req.url === '/request-tagging-query-server') return res.end(requestTaggingServers['request-tagging-query']);
		if (req.url === '/service-worker-request-tagging-server') return res.end(serviceWorkerFragmentServer);
		if (req.url?.startsWith('/service-worker-request-tagging/sw.')) {
			// this Service Worker's gateway fetches from the fragment's own origin, which `connect-src 'self'` doesn't allow
			const setHeader = res.setHeader.bind(res);
			res.setHeader = (name, value) => (/^content-security-policy$/i.test(name) ? res : setHeader(name, value));
		}
		if (!isTagged(req) && handleRequest('host', req, res)) return;
		next();
	});

	const { fragmentGatewayMiddleware, upgrade } = await getFragmentGatewayMiddleware(
		getServerUrl,
		requestTaggingServers,
	);
	server.middlewares.use((req, res, next) => void fragmentGatewayMiddleware(req, res, next));
	server.httpServer!.on('upgrade', (req, socket, head) => {
		// The gateway in the Service Worker sends these to the host if it can't tell the browser where they should go.
		if (req.url!.startsWith('/__wf/_/request/service-worker-request-tagging/')) {
			return handleUpgrade('forwarded by the host', req, socket, head);
		}
		if (!upgrade(req, socket, head)) handleUpgrade('host', req, socket, head);
	});
}

const isTagged = (req: http.IncomingMessage) => req.url!.includes('__wf-fragment-id=');

async function getFragmentGatewayMiddleware(getServerUrl: () => string, requestTaggingServers: Record<string, string>) {
	const fragmentGateway = new FragmentGateway();
	(await glob('**/', { ignore: ['dist/**', 'public/**', 'node_modules/**'] })).forEach((appDir) => {
		// ignore current dir
		if (appDir === '.') return;

		// don't register fragment for a special test that validates we don't infinitely recurse when a fragment is not registered
		if (appDir === 'fragment-infinite-recursion-breaker') return;
		if (SERVICE_WORKER_SCENARIOS.includes(appDir)) return;

		const fragmentId = path.basename(appDir);

		console.log(`Registering fragment: ${fragmentId}`);
		const fragmentConfig: FragmentConfig = {
			fragmentId: fragmentId,
			piercing: process.env.PIERCING === 'false' ? false : true,
			routePatterns: [`/${fragmentId}/:_*`],
			get endpoint() {
				return requestTaggingServers[fragmentId] ?? getServerUrl();
			},
		};

		// fragment specific config
		switch (fragmentId) {
			case 'fragment-x-frame-options-deny':
				fragmentConfig.iframeHeaders = { 'X-Frame-Options': 'deny' };
				break;
			case 'fragment-redirects':
				// only the fragment's "app" is a fragment route, so that /fragment-redirects/ is served by the app shell
				fragmentConfig.routePatterns = ['/fragment-redirects/app/:_*'];
				break;
			case 'nested-iframes':
			case 'nested-iframes-portaled':
				fragmentConfig.exportNamedIframes = true;
				break;
			case 'request-tagging-query':
				fragmentConfig.requestTagging = 'query';
				break;
			case 'fragment-csp':
				fragmentConfig.iframeHeaders = {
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

		fragmentGateway.registerFragment(fragmentConfig);
	});

	const fragmentGatewayMiddleware = getNodeMiddleware(fragmentGateway, { mode: 'development' });

	/**
	 * Middleware to handle requests for fragments in Vite.
	 */
	function fragmentViteMiddleware(req: http.IncomingMessage, res: http.ServerResponse, next: () => void) {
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
			if (req.url === '/fragment-request-tagging/echo') {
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
			// zone-js-host-injected-client reuses the fragment of zone-js-host
			if (req.url === '/zone-js-host-injected-client/fragment.html') {
				req.url = '/zone-js-host/fragment.html';
			}
			return next();
		}

		// If the request is coming straight from the browser, then service it via the gateway.
		return fragmentGatewayMiddleware(req, res, next);
	}

	return { fragmentGatewayMiddleware: fragmentViteMiddleware, upgrade: fragmentGatewayMiddleware.upgrade };
}
