/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';
import { throwOnWarnings } from '../gateway.utils';

declare const self: ServiceWorkerGlobalScope;

const gateway = new FragmentGateway();
throwOnWarnings(() => {
	gateway.registerFragment({
		fragmentId: 'test.service-worker-gateway',
		piercing: new URL(self.location.href).searchParams.get('piercing') !== 'false',
		routes: { navigations: ['/service-worker-gateway/:_*'], assets: ['/service-worker-gateway/:_*'] },
		// the vite server serves fragment.html to requests from a gateway, see vite.config.ts
		endpoint: self.location.origin,
	});
	// the same fragment with an endpoint function, for requests that name it in their X-Web-Fragment-Id header
	gateway.registerFragment({
		fragmentId: 'test.service-worker-gateway-function',
		piercing: false,
		routes: { navigations: ['/service-worker-gateway/:_*'], assets: ['/service-worker-gateway/:_*'] },
		endpoint: () => self.location.origin,
	});
	// and with one that returns a Request, which reads the body first as in the docs
	gateway.registerFragment({
		fragmentId: 'test.service-worker-gateway-request',
		piercing: false,
		routes: { navigations: ['/service-worker-gateway/:_*'], assets: ['/service-worker-gateway/:_*'] },
		endpoint: async (request) => {
			const { pathname, search } = new URL(request.url);
			const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
			return new Request(new URL(`${pathname}${search}`, self.location.origin), {
				method: request.method,
				headers: request.headers,
				body: hasBody ? await request.blob() : undefined,
				signal: request.signal,
			});
		},
	});
});

const middleware = getWebMiddleware(gateway);

// as in the docs: no skipWaiting() or clients.claim(), and no navigation preload, which the gateway doesn't use
self.addEventListener('activate', (event) => event.waitUntil(self.registration.navigationPreload?.disable()));
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest)));
});
