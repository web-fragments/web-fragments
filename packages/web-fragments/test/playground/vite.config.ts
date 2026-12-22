import { defineConfig, ViteDevServer, PreviewServer } from 'vite';
import { glob } from 'glob';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { FragmentGateway } from '../../src/gateway';
import { getNodeMiddleware } from '../../src/gateway/middleware/node';
import { handleRequest, handleUpgrade, startFragmentServer } from './url-tagging/server';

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
			input:
				// create an input map for rollup from all html files in the current directory
				(await glob('**/*.html', { ignore: 'dist/**' })).reduce<Record<string, string>>((config, path) => {
					// the key will become a filename for the js bundle, so escape all / to _
					const scriptName = path.replaceAll('/', '_');
					config[scriptName] = path;
					return config;
				}, {}),
		},
	},

	server: {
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
	],
});

async function configurePlaygroundRedirectsMiddleware(server: ViteDevServer | PreviewServer) {
	server.middlewares.use(function playgroundRedirectMiddleware(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		next: () => void,
	) {
		if (req.url === '/baz/' || req.url === '/baz') {
			req.url = '/baz/index.html';
		}

		// simulate a slow network for requests with a ?delay=<ms> query param
		const delay = Number(new URL(req.url!, 'http://localhost').searchParams.get('delay'));
		if (delay > 0) {
			setTimeout(next, delay);
			return;
		}
		next();
	});
}

/**
 * Serves the files in public/third-party-origin/ from a second origin, http://127.0.0.1:<free port>, for tests that need
 * a cross-origin iframe, such as nested-iframes. Pages get the origin from /third-party-origin.
 */
async function configureThirdPartyOrigin(server: ViteDevServer | PreviewServer) {
	const thirdPartyDir = path.resolve(import.meta.dirname, 'public/third-party-origin');
	const thirdPartyServer = http.createServer((req, res) => {
		const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
		const filePath = path.join(thirdPartyDir, path.normalize(pathname.replace(/^\/third-party-origin\//, '/')));
		if (!filePath.startsWith(thirdPartyDir + path.sep) || !fs.existsSync(filePath)) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		fs.createReadStream(filePath).pipe(res);
	});
	await once(thirdPartyServer.listen(0, '127.0.0.1'), 'listening');
	server.httpServer!.once('close', () => thirdPartyServer.close());

	const { port } = thirdPartyServer.address() as AddressInfo;
	server.middlewares.use(function thirdPartyOriginMiddleware(req, res, next) {
		if (req.url !== '/third-party-origin') return next();
		res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`http://127.0.0.1:${port}`);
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
		const host =
			addressInfo.address === '::' || addressInfo.address === '::1' || addressInfo.address === '0.0.0.0'
				? 'localhost'
				: addressInfo.address;
		const port = addressInfo.port;

		serverUrl = `${protocol}://${host}:${port}`;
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
	// The fragments of the url-tagging scenario have servers of their own.
	const urlTaggingServers: Record<string, string> = {
		'url-tagging': await startFragmentServer('url-tagging', server.httpServer!),
		'url-tagging-query': await startFragmentServer('url-tagging-query', server.httpServer!),
	};
	server.middlewares.use((req, res, next) => {
		if (req.url === '/url-tagging-query-server') return res.end(urlTaggingServers['url-tagging-query']);
		if (!isTagged(req) && handleRequest('host', req, res)) return;
		next();
	});

	const { fragmentGatewayMiddleware, upgrade } = await getFragmentGatewayMiddleware(getServerUrl, urlTaggingServers);
	server.middlewares.use(fragmentGatewayMiddleware);
	server.httpServer!.on('upgrade', (req, socket, head) => {
		if (!upgrade(req, socket, head)) handleUpgrade('host', req, socket, head);
	});
}

const isTagged = (req: http.IncomingMessage) => req.url!.includes('__wf-fragment-id=');

async function getFragmentGatewayMiddleware(getServerUrl: () => string, urlTaggingServers: Record<string, string>) {
	const fragmentGateway = new FragmentGateway();
	(await glob('**/', { ignore: ['dist/**', 'public/**', 'node_modules/**'] })).forEach((appDir) => {
		// ignore current dir
		if (appDir === '.') return;

		// don't register fragment for a special test that validates we don't infinitely recurse when a fragment is not registered
		if (appDir === 'fragment-infinite-recursion-breaker') return;

		const fragmentId = path.basename(appDir);

		console.log(`Registering fragment: ${fragmentId}`);
		const fragmentConfig: FragmentConfig = {
			fragmentId: fragmentId,
			piercing: process.env.PIERCING === 'false' ? false : true,
			routePatterns: [`/${fragmentId}/:_*`],
			get endpoint() {
				return urlTaggingServers[fragmentId] ?? getServerUrl();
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
			case 'url-tagging':
				fragmentConfig.urlTagging = 'path';
				break;
			case 'url-tagging-query':
				fragmentConfig.urlTagging = 'query';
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

	const fragmentGatewayMiddleware = getNodeMiddleware(fragmentGateway);

	/**
	 * Middleware to handle requests for fragments in Vite.
	 */
	function fragmentViteMiddleware(req: http.IncomingMessage, res: http.ServerResponse, next: () => void) {
		// TODO: Disable compression for now as the web-to-node adapter seems to have an issue with it.
		// Otherwise http request hang and no responses are ever sent in spite of the adapter flushing them to Node.
		delete req.headers['accept-encoding'];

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
			// the fragment-redirects fragment responds to these paths with a redirect
			const redirects: Record<string, string> = {
				'/fragment-redirects/app/redirect-in': '/fragment-redirects/app/redirected',
				'/fragment-redirects/app/redirect-out': '/fragment-redirects/?out',
			};
			if (req.url && redirects[req.url]) {
				res.writeHead(302, { Location: redirects[req.url] });
				res.end();
				return;
			}
			if (req.url === '/fragment-redirects/app/redirected') {
				req.url = '/fragment-redirects/fragment.html';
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
