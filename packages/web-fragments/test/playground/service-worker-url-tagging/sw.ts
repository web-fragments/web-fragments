/// <reference lib="WebWorker" />
import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';

declare const self: ServiceWorkerGlobalScope;

const params = new URL(self.location.href).searchParams;
const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'service-worker-url-tagging',
	piercing: params.get('piercing') !== 'false',
	routePatterns: ['/service-worker-url-tagging/:_*'],
	// the fragment's own server, on another origin than the page, see vite.config.ts
	endpoint: params.get('endpoint')!,
	urlTagging: params.get('tagging') as 'path' | 'query',
});

const middleware = getWebMiddleware(gateway);

self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest)));
});
