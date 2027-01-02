/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';
import { throwOnWarnings } from '../gateway.utils';

declare const self: ServiceWorkerGlobalScope;

// The gateway combined with a Service Worker's own request handling, as in the docs: a cache-first strategy that handles
// every request, and asks the gateway instead of the network for what it doesn't have.

const gateway = new FragmentGateway();
throwOnWarnings(() => {
	gateway.registerFragment({
		fragmentId: 'test.service-worker-composition',
		piercing: new URL(self.location.href).searchParams.get('piercing') !== 'false',
		routes: { navigations: ['/service-worker-composition/:_*'], assets: ['/service-worker-composition/:_*'] },
		// the vite server serves fragment.html to requests from a gateway, see vite.config.ts
		endpoint: self.location.origin,
	});
});

const middleware = getWebMiddleware(gateway);

const fetchThroughGateway = (request: Request) => middleware(request, (shellRequest = request) => fetch(shellRequest));

async function handleRequest(event: FetchEvent, request = event.request): Promise<Response> {
	const cache = await caches.open(cacheNameFor(request));
	const cached = await cache.match(request);
	if (cached) return cached;
	const response = await fetchThroughGateway(request);
	// a partial response (206) can't be cached, and caching in the background lets the page stream
	if (request.method === 'GET' && response.status === 200) event.waitUntil(cache.put(request, response.clone()));
	return response;
}

// the gateway answers one URL differently for a page, reframed's iframe and <web-fragment>, see the docs
function cacheNameFor(request: Request): string {
	if (request.headers.has('x-fragment-mode')) return 'fragments';
	return request.destination === 'document' || request.destination === 'iframe'
		? `pages-${request.destination}`
		: 'assets';
}

// as in the docs: no skipWaiting() or clients.claim(), and no navigation preload, which the gateway doesn't use
self.addEventListener('activate', (event) => event.waitUntil(self.registration.navigationPreload?.disable()));
self.addEventListener('fetch', (event) => event.respondWith(handleRequest(event)));
