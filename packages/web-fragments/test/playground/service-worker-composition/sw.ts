/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';

declare const self: ServiceWorkerGlobalScope;

// The gateway combined with a Service Worker's own request handling, as in the gateway docs: here a cache-first
// strategy, which handles the app shell's requests as next() and the fragment's requests as the fragment's endpoint.
async function handleRequest(request: Request, cacheName = 'app'): Promise<Response> {
	const cache = await caches.open(cacheName);
	const cached = await cache.match(request);
	if (cached) return cached;
	const response = await fetch(request);
	if (request.method === 'GET' && response.ok) await cache.put(request, response.clone());
	return response;
}

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'service-worker-composition',
	piercing: new URL(self.location.href).searchParams.get('piercing') !== 'false',
	routePatterns: ['/service-worker-composition/:_*'],
	// the vite server serves fragment.html to requests from a gateway, see vite.config.ts
	endpoint: (request, init) => {
		const { pathname, search } = new URL((request as Request).url);
		const fragmentUrl = new URL(`${pathname}${search}`, self.location.origin);
		// a separate cache, since the app shell and the fragment share the URL of a pierced route
		return handleRequest(new Request(fragmentUrl, new Request(request, init)), 'fragments');
	},
});

const middleware = getWebMiddleware(gateway);

self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, () => handleRequest(event.request)));
});
