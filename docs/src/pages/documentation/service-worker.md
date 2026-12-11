---
title: 'Service Worker gateway'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-10
---

When you can't deploy the gateway as an edge or server middleware, the same gateway code obtained via `getWebMiddleware()` can run in the browser instead — deployed as a [Service Worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API) that ships as one of your application's static files.

Prefer edge or server middleware wherever you can run it: [Deploying the gateway](/documentation/deployment) compares the options and their trade-offs. This page covers how the Service Worker gateway works and how to set it up.

## How it works

- The Service Worker intercepts the requests of your pages in its scope and runs the gateway on them, so fragments are fetched and pierced into your pages in the browser.
- The first visit isn't pierced: the Service Worker isn't installed yet. The page registers it and reloads, as shown below.
- Requests to other origins aren't routed to fragments. They pass through the Service Worker untouched.
- When a fragment endpoint redirects, the Service Worker can't pass the redirect on to the page. It follows the redirect, then redirects the page to the target on your application's origin, where the gateway routes it as usual.

## Setting it up

### The Service Worker

```javascript
// sw.js, registered with navigator.serviceWorker.register('/sw.js', { type: 'module' })
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	endpoint: 'https://mycart.example.com',
});

const middleware = getWebMiddleware(gateway);

// the gateway doesn't use navigation preload, see "Navigation preload" below
self.addEventListener('activate', (event) => event.waitUntil(self.registration.navigationPreload?.disable()));
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, () => fetch(event.request)));
});
```

Bundle `sw.js` with a bundler that resolves the `browser` export condition, such as Vite, so that the gateway's WebAssembly HTML rewriter is emitted as an asset. Serve it from your application's origin, for example as `/sw.js`.

### Registering it and the first visit

The page that registers the Service Worker isn't served by it, so initialize Web Fragments once the Service Worker controls the page:

```javascript
import { initializeWebFragments } from 'web-fragments';

if (!('serviceWorker' in navigator) || navigator.serviceWorker.controller) {
	// without Service Worker support, there's no gateway, so the fragments show their load error
	initializeWebFragments();
} else {
	navigator.serviceWorker
		.register('/sw.js', { type: 'module' })
		.then(() => navigator.serviceWorker.ready)
		.then(() => location.reload());
}
```

## Fragment endpoints

The browser fetches the fragments, not your server:

- **Reachable from browsers.** A fragment endpoint must be reachable from your visitors' browsers, not only from your servers.
- **CORS.** An endpoint on another origin must allow [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) requests from your application's origin, including the headers that the gateway and `<web-fragment>` add: `x-forwarded-host`, `x-forwarded-proto`, `x-fragment-mode`, `x-web-fragment-id` and any `additionalHeaders`.
- **Preflight requests.** Those headers make the browser send a preflight request first, so set `Access-Control-Max-Age` to cache it.
- **Cookies** are only sent to an endpoint on your application's origin. If a fragment needs them, serve it from your origin, for example with your host's or CDN's proxy rewrites.

**The gateway's configuration is public.** Everything you pass to the gateway ships to the browser in `sw.js`, so don't put API keys or other secrets in `additionalHeaders` or endpoint URLs. The gateway's routing runs on your visitors' devices, so it can't be used for access control either.

## Updating the gateway

A Service Worker controls all the open tabs of your application at once, and the browser updates it in its own way:

- **A new `sw.js` waits.** The browser checks for a new `sw.js` when the user navigates to a page in its scope. A new version installs, then waits until every tab that uses the old one has closed. Until then, new fragments, routes and endpoints, and Web Fragments upgrades, don't reach that user.
- **Don't take over open tabs.** Calling `skipWaiting()` makes a new version take over right away, so a page that the old gateway pierced would be served by the new one, with different routes, endpoints or a different Web Fragments version.

We recommend that your application shows a notice when an update is waiting, and reloads all its tabs when the user accepts:

```javascript
// in your application, alongside the registration above
navigator.serviceWorker.getRegistration().then((registration) => {
	if (!registration) return;
	// showUpdateNotice() is your application's own UI: it calls the function it gets when the user accepts
	const offerUpdate = (worker) => showUpdateNotice(() => worker.postMessage('skip-waiting'));

	if (registration.waiting) offerUpdate(registration.waiting);
	registration.addEventListener('updatefound', () => {
		const worker = registration.installing;
		worker.addEventListener('statechange', () => {
			if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
		});
	});

	// tabs that stay open for a long time don't navigate, so check for updates every hour too
	setInterval(() => registration.update(), 60 * 60 * 1000);
});

// every tab reloads when the new version takes over, so that no page mixes two versions
let reloading = false;
navigator.serviceWorker.addEventListener('controllerchange', () => {
	if (reloading) return;
	reloading = true;
	location.reload();
});
```

```javascript
// sw.js: take over when the user accepts the update
self.addEventListener('message', (event) => {
	if (event.data === 'skip-waiting') self.skipWaiting();
});
```

Ship the `controllerchange` listener with your first Service Worker gateway: the tabs of a version reload only if that version's pages listen for it.

**For an urgent fix,** you can skip the notice: add `self.addEventListener('install', () => self.skipWaiting())` to `sw.js`, and every tab reloads as soon as the new version takes over. Your users lose any unsaved state in open tabs.

## Navigation preload

The gateway answers every navigation itself, including the hidden iframes of fragments, and never reads `event.preloadResponse`. If [navigation preload](https://developer.mozilla.org/en-US/docs/Web/API/NavigationPreloadManager) is on, every navigation also goes to your host, and the response is thrown away. The setting is stored with the registration and survives updates, so an earlier Service Worker on the same scope may have turned it on. The example above turns it off when the Service Worker activates.

If you combine the gateway with a Service Worker that uses navigation preload, keep it on, and use `event.preloadResponse` in the function you pass as `next`.

## Combining it with an existing Service Worker

Only one Service Worker controls a page, so if your application already has one, for example for caching, offline pages or push notifications, add the gateway to it instead of registering a second one. The gateway is middleware, so it combines with your Service Worker's own request handling, or with a third-party library's, in two places:

- **`next`**, the middleware's second argument, handles every request that the gateway passes on: requests that match no fragment, requests to other origins, and the app shell of a pierced page.
- **A fragment's `endpoint`** can be a fetch function instead of a URL. The gateway then makes the fragment's requests through it: the fragment's HTML, its soft navigations and its assets, which never reach `next`. The function gets the request for your application's origin, so it sends it on to the fragment's origin itself.

```javascript
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

// your Service Worker's existing request handling, here a cache-first strategy
async function handleRequest(request, cacheName = 'app') {
	const cache = await caches.open(cacheName);
	const cached = await cache.match(request);
	if (cached) return cached;
	const response = await fetch(request);
	if (request.method === 'GET' && response.ok) await cache.put(request, response.clone());
	return response;
}

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	// a fetch function instead of the endpoint's URL, so that fragment requests go through handleRequest() too
	endpoint: (request, init) => {
		const { pathname, search } = new URL(request.url);
		const fragmentUrl = new URL(`${pathname}${search}`, 'https://mycart.example.com');
		return handleRequest(new Request(fragmentUrl, new Request(request, init)), 'fragments');
	},
});

const middleware = getWebMiddleware(gateway);

// keep your Service Worker's other event listeners, such as install, activate or push
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, () => handleRequest(event.request)));
});
```

Keep in mind:

- **Respond from one `fetch` listener.** Only one listener can call `event.respondWith()` for a request; a second call throws. If your Service Worker already responds to every request, call the gateway from that listener, as above, instead of adding a listener for it.
- **Keep app shell and fragment responses apart in caches.** A pierced route serves the app shell to the page and the fragment to the gateway at the same path, so a cache that matches by URL alone can return one for the other. Use separate caches, as above, or include the origin of the fragment endpoint in the key.

## Classic Service Workers

We recommend module Service Workers, registered with `{ type: 'module' }`, whenever you can.

As a legacy option, for an existing classic Service Worker that you can't switch to a module yet, for example one that loads code with `importScripts()`, bundle the gateway into it as a classic script. Your bundler must then:

- resolve the URL of the gateway's WebAssembly file, which the gateway finds with `import.meta.url`, against the Service Worker's own URL, since classic scripts have no `import.meta`;
- emit the WebAssembly file instead of inlining it as a `data:` URL, which Chromium can't fetch in a Service Worker.

## Removing it

Browsers keep an installed Service Worker until it's removed. When you move to edge or server middleware, stop registering the Service Worker and deploy a `sw.js` that removes itself:

```javascript
// sw.js
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', () => self.registration.unregister());
```
