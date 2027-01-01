/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';

declare const self: ServiceWorkerGlobalScope;

const params = new URL(self.location.href).searchParams;
// the fragment's own server, on another origin than the page, see vite.config.ts
const server = params.get('server')!;

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'service-worker-request-tagging',
	piercing: params.get('piercing') !== 'false',
	routePatterns: ['/service-worker-request-tagging/:_*'],
	endpoint: { function: async () => server, 'changes-path': changePath }[params.get('endpoint')!] ?? server,
	requestTagging: params.get('tagging') as 'path' | 'query',
});

async function changePath(request: Request) {
	const { pathname, search } = new URL(request.url);
	const body = request.method === 'POST' ? await request.blob() : undefined;
	return new Request(`${server}/base${pathname}${search}`, { method: request.method, headers: request.headers, body });
}

const middleware = getWebMiddleware(gateway);

self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest)));
});
