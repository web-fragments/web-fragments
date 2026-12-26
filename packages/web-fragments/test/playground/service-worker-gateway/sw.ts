/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';

declare const self: ServiceWorkerGlobalScope;

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'service-worker-gateway',
	piercing: new URL(self.location.href).searchParams.get('piercing') !== 'false',
	routePatterns: ['/service-worker-gateway/:_*'],
	// the vite server serves fragment.html to requests from a gateway, see vite.config.ts
	endpoint: self.location.origin,
});
// the same fragment with an endpoint function, for requests that name it in their X-Web-Fragment-Id header
gateway.registerFragment({
	fragmentId: 'service-worker-gateway-function',
	piercing: false,
	routePatterns: ['/service-worker-gateway/:_*'],
	endpoint: () => self.location.origin,
});

const middleware = getWebMiddleware(gateway);

// as in the docs: no skipWaiting() or clients.claim(), and no navigation preload, which the gateway doesn't use
self.addEventListener('activate', (event) => event.waitUntil(self.registration.navigationPreload?.disable()));
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest)));
});
