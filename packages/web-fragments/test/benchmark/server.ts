import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type InlineConfig, type Rolldown } from 'vite';
import { startSample, type App } from './apps.ts';

/**
 * How an app is loaded: `standalone` as a page of its own, or as a fragment that a gateway pierces into an app shell
 * that contains nothing else. `current` and `baseline` do that with two versions of web-fragments.
 */
export type Variant = 'standalone' | 'baseline' | 'current';

const here = import.meta.dirname;
/** Where the benchmark puts its build output and results. */
export const outDir = path.join(here, 'node_modules/.benchmark');

type Files = Map<string, string | Uint8Array>;

async function bundle(config: InlineConfig): Promise<Files> {
	const result = (await build({ configFile: false, logLevel: 'warn', ...config })) as
		Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
	const { output } = Array.isArray(result) ? result[0] : result;
	return new Map(output.map((file) => [file.fileName, file.type === 'chunk' ? file.code : file.source]));
}

/** Builds the table app like a production app, and returns its files. */
function buildTableApp() {
	return bundle({ root: path.join(here, 'table-app'), base: '/table/', build: { write: false } });
}

/**
 * Builds web-fragments from its source: the script of the app shell, minified like an app would ship it, and the
 * gateway. The source can come from another commit, but its dependencies are always the installed ones.
 */
async function buildWebFragments(variant: Variant, source: string) {
	const hostScript = path.join(outDir, `host-${variant}.ts`);
	const elements = JSON.stringify(path.join(source, 'elements/index.ts'));
	mkdirSync(outDir, { recursive: true });
	writeFileSync(hostScript, `import { initializeWebFragments } from ${elements};\n\ninitializeWebFragments();\n`);
	const client = await bundle({
		root: here,
		base: '/__host/',
		build: { write: false, rolldownOptions: { input: hostScript } },
	});
	const gatewayDir = path.join(outDir, `gateway-${variant}`);
	await bundle({
		root: here,
		build: {
			ssr: true,
			outDir: gatewayDir,
			emptyOutDir: true,
			rolldownOptions: {
				input: {
					index: path.join(source, 'gateway/index.ts'),
					node: path.join(source, 'gateway/middleware/node.ts'),
				},
				output: { entryFileNames: '[name].mjs' },
			},
		},
	});
	const load = (file: string) => import(pathToFileURL(path.join(gatewayDir, file)).href);
	const [{ FragmentGateway }, { getNodeMiddleware }] = await Promise.all([load('index.mjs'), load('node.mjs')]);
	return { client, FragmentGateway, getNodeMiddleware };
}

/**
 * Fetches from the sample's server once, and then answers from memory, so that the time the fragment's server takes
 * isn't measured and its noise doesn't hide the difference between the variants.
 */
function cachedFetch(origin: string) {
	const responses = new Map<string, Promise<{ status: number; headers: [string, string][]; body: ArrayBuffer }>>();
	return async (pathAndSearch: string) => {
		let response = responses.get(pathAndSearch);
		if (!response) {
			response = fetch(origin + pathAndSearch, { headers: { accept: '*/*' } }).then(async (response) => ({
				status: response.status,
				headers: [...response.headers].filter(([name]) => ['content-type', 'cache-control', 'link'].includes(name)),
				body: await response.arrayBuffer(),
			}));
			responses.set(pathAndSearch, response);
		}
		const { status, headers, body } = await response;
		return new Response(body, { status, headers });
	};
}

function contentType(file: string) {
	return file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html;charset=utf-8';
}

function serveFiles(files: Files, base: string) {
	return async (pathname: string) => {
		const name = pathname.slice(base.length) || 'index.html';
		const file = files.get(name);
		return file === undefined
			? new Response('Not found', { status: 404 })
			: new Response(file as BodyInit, { headers: { 'content-type': contentType(name) } });
	};
}

async function listen(handler: http.RequestListener) {
	const server = http.createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
	return { server, url: `http://localhost:${(server.address() as AddressInfo).port}` };
}

async function send(res: http.ServerResponse, response: Response) {
	res.writeHead(response.status, Object.fromEntries(response.headers));
	res.end(Buffer.from(await response.arrayBuffer()));
}

/** Starts one server for each variant, and returns their URLs. */
export async function startServers(apps: App[], sources: Partial<Record<Variant, string>>) {
	const stops: (() => void)[] = [];
	const fetchers = new Map<App, (pathAndSearch: string) => Promise<Response>>();
	for (const app of apps) {
		if (app.sample) {
			const sample = await startSample(app.sample);
			stops.push(sample.stop);
			fetchers.set(app, cachedFetch(sample.url));
		} else {
			fetchers.set(app, serveFiles(await buildTableApp(), '/table/'));
		}
	}

	const urls: Partial<Record<Variant, string>> = {};
	const start = async (variant: Variant, handler: http.RequestListener) => {
		const { server, url } = await listen(handler);
		stops.push(() => (server.close(), server.closeAllConnections()));
		urls[variant] = url;
	};

	const prefixes = apps.flatMap((app) =>
		app.routePatterns.map((pattern) => ({ prefix: pattern.replace('/:_*', ''), fetcher: fetchers.get(app)! })),
	);
	await start('standalone', async (req, res) => {
		const match = prefixes.find(({ prefix }) => req.url!.startsWith(prefix));
		await send(res, match ? await match.fetcher(req.url!) : new Response(null, { status: 404 }));
	});

	for (const [variant, source] of Object.entries(sources) as [Variant, string][]) {
		const { client, FragmentGateway, getNodeMiddleware } = await buildWebFragments(variant, source);
		const [entry] = client.keys();
		const hostFiles = serveFiles(client, '/__host/');

		const gateway = new FragmentGateway();
		for (const app of apps) {
			gateway.registerFragment({
				fragmentId: app.id,
				routePatterns: app.routePatterns,
				endpoint: (input: Request | string | URL) => {
					const { pathname, search } = new URL(input instanceof Request ? input.url : input);
					return fetchers.get(app)!(pathname + search);
				},
			});
		}
		const middleware = getNodeMiddleware(gateway, { mode: 'production' });

		await start(variant, (req, res) =>
			middleware(req, res, async () => {
				const app = apps.find((app) => req.url === app.path);
				if (app) {
					await send(
						res,
						new Response(
							`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>App shell</title>` +
								`<script type="module" src="/__host/${entry}"></script></head>` +
								`<body><web-fragment fragment-id="${app.id}"></web-fragment></body></html>`,
							{ headers: { 'content-type': 'text/html;charset=utf-8' } },
						),
					);
				} else if (req.url!.startsWith('/__host/')) {
					await send(res, await hostFiles(req.url!));
				} else {
					await send(res, new Response(null, { status: 404 }));
				}
			}),
		);
	}

	return { urls, stop: () => stops.forEach((stop) => stop()) };
}
