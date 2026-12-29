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
	endpoint: 'https://cart.example.com',
});

const middleware = getWebMiddleware(gateway);

// the gateway doesn't use navigation preload, see "Navigation preload" below
self.addEventListener('activate', (event) => event.waitUntil(self.registration.navigationPreload?.disable()));
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest)));
});
```

Bundle `sw.js` with a bundler that resolves the `browser` export condition, such as Vite, so that the gateway's WebAssembly HTML rewriter is emitted as an asset. Serve it from your application's origin, for example as `/sw.js`.

### Browsers without URLPattern

The gateway matches route patterns with the browser's built-in [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API), which Chrome and Edge 95+, Firefox 142+ and Safari 26+ have. To support older browsers, install the `urlpattern-polyfill` package and import it at the top of `sw.js`, before the gateway:

```javascript
import 'urlpattern-polyfill';
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';
```

On Node.js 22, the gateway loads the polyfill by itself, but a Service Worker can't: Service Workers don't allow `import()`. Without `URLPattern`, the gateway answers requests with an error that says to add this import.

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
- **CORS.** An endpoint on another origin must allow [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) requests from your application's origin, including the headers that the gateway and `<web-fragment>` add: `x-forwarded-host`, `x-forwarded-proto`, `x-fragment-mode`, `x-web-fragment-id` and any `additionalHeaders`. If the fragment uses `EventSource`, also allow `last-event-id`, which browsers send when they reconnect.
- **Preflight requests.** Those headers make the browser send a preflight request first, so set `Access-Control-Max-Age` to cache it.
- **Cookies** are only sent to an endpoint on your application's origin. If a fragment needs them, serve it from your origin, for example with your host's or CDN's proxy rewrites.

### WebSockets and beacons

A Service Worker never sees WebSocket handshakes, so the gateway can't connect them. A fragment's [WebSockets](/documentation/gateway#websockets-eventsource-and-beacons) connect to its server directly instead, and the fragment's code stays the same:

```
the cart calls       new WebSocket('/updates')
the browser requests wss://cart.example.com/updates
```

Beacons that the fragment sends with `navigator.sendBeacon()` go there directly too, because Firefox doesn't pass those sent while the user leaves the page to a Service Worker. `EventSource` requests do go through it.

The gateway tells the browser where that server is with the `x-web-fragment-direct-endpoint` response header, or the `direct-endpoint` attribute of a pierced fragment. Most fragments work well this way. Check these points:

- **Origin.** The fragment's server must accept your application's origin in the `Origin` header.
- **Headers.** Requests that go there directly don't have the headers that the gateway adds, such as `x-forwarded-host` and your `additionalHeaders`.
- **JSON beacons.** For a beacon with a type such as `application/json`, the browser first sends a CORS preflight request. The fragment's server must answer it with `Access-Control-Allow-Origin` set to your application's origin, `Access-Control-Allow-Headers: content-type` and `Access-Control-Allow-Credentials: true`. Beacons with text, form data or URL parameters work without that.
- **Content Security Policy.** If the fragment has a policy in its `iframeHeaders`, its `connect-src` must allow the server's origin, with `wss:` for WebSockets and `https:` for beacons.
- **Cookies.** If the server is on another site than your application, browsers may not send its cookies, depending on the browser and the cookie's `SameSite` attribute. Use a server on the same site, or a token.
- **Endpoint functions.** If the function returns an origin, or a `Request` with the same path and query, the gateway uses the origin that it returned for the fragment's html. The function isn't called for WebSockets and beacons then, so it has to treat their URLs in the same way. If it changes the path or query, or returns a `Response`, the browser can't know where a WebSocket should go. The fragment's beacons then go through the Service Worker, and its WebSockets go to your own host, at `/__wf/_/request/<fragmentId>/` by default. Forward that path to a server that runs the gateway as middleware.

Use edge or server middleware instead if:

- browsers can't reach the fragment's server, or it doesn't accept your application's origin
- the sockets need cookies from another site
- the fragment's endpoint function changes the path or query, or returns a `Response`, and your host can't forward a path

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

If you combine the gateway with a Service Worker that uses navigation preload, keep it on, and use `event.preloadResponse` in the `next` function that you pass to the gateway.

## Combining it with an existing Service Worker

Only one Service Worker controls a page, so if your application already has one, for example for caching, offline pages or push notifications, add the gateway to it instead of registering a second one.

The gateway is middleware, so put it where your Service Worker goes to the network. Your Service Worker then handles every request first, as it did before, and asks the gateway instead of `fetch()` for what it doesn't answer itself:

```javascript
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	endpoint: 'https://cart.example.com',
});

const middleware = getWebMiddleware(gateway);

// the gateway in place of the network: it routes the request to your application or a fragment, and pierces pages
const fetchThroughGateway = (request) => middleware(request, (shellRequest = request) => fetch(shellRequest));

// your Service Worker's existing request handling, here a cache-first strategy
async function handleRequest(event, request = event.request) {
	const cache = await caches.open(cacheNameFor(request));
	const cached = await cache.match(request);
	if (cached) return cached;
	const response = await fetchThroughGateway(request);
	// a partial response (206) can't be cached, and caching in the background lets the page stream
	if (request.method === 'GET' && response.status === 200) event.waitUntil(cache.put(request, response.clone()));
	return response;
}

// keep your Service Worker's other event listeners, such as install, activate or push
self.addEventListener('fetch', (event) => event.respondWith(handleRequest(event)));
```

Your caching then applies to what the gateway returns, so a pierced page is cached as a whole, with its fragment, like a CDN in front of a server-side gateway caches it. A page that your Service Worker serves from its cache keeps the fragment it was cached with until you update that cache.

The gateway's own requests to fragment endpoints don't go through your Service Worker's request handling: a Service Worker's own `fetch()` calls never trigger its `fetch` event. That's the same as on a server, where the gateway's requests to fragment endpoints don't pass through the server's middleware either.

You can also put the gateway in front and pass your existing handling as `next`, for example `middleware(event.request, (shellRequest = event.request) => handleRequest(event, shellRequest))`. Then only the requests that the gateway sends to your application go through your handling, and the requests it routes to fragments don't.

Keep in mind:

- **Respond from one `fetch` listener.** Only one listener can call `event.respondWith()` for a request; a second call throws. If your Service Worker already responds to every request, call the gateway from that listener, as above, instead of adding a listener for it.
- **Don't let a cache mix up responses for the same URL.** The gateway answers one URL differently depending on who asks: a page gets the app shell with the fragment pierced into it, reframed's hidden iframe gets a stub, and `<web-fragment>` gets the fragment's own html. Its responses vary on the `Sec-Fetch-Dest` request header, but a Service Worker sees requests before the browser adds that header, so the [Cache API](https://developer.mozilla.org/en-US/docs/Web/API/Cache), which matches by URL and the request headers named in `Vary`, can return one for another. Keep them in separate caches, for example by the request's `destination`, and fragment html, which `<web-fragment>` requests with an `X-Fragment-Mode` header, apart from both:

  ```javascript
  function cacheNameFor(request) {
  	if (request.headers.has('x-fragment-mode')) return 'fragments';
  	return request.destination === 'document' || request.destination === 'iframe'
  		? `pages-${request.destination}`
  		: 'assets';
  }
  ```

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
