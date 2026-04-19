---
title: 'Gateway'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-08
---

## What is the Fragments Gateway

The fragment gateway enables web fragments and the application containing them to live on a single origin.
Operating the micro-frontend deployment on a single origin avoid configuration overhead and performance issues of cross-origin requests.

The gateway routes all requests from the browser to the right destination — either the existing application, fragment endpoints, or both.

The fragment gateway is implemented as a lightweight middleware that is compatible with both Node.js or Web based request/response APIs.

## Gateway usage

Before a gateway can be installed as a middleware, it needs to be configured.

```javascript
import { FragmentGateway } from 'web-fragments/gateway';

const gateway = new FragmentGateway(config);
```

A fragment gateway configuration object can define `piercingStyles` which can position fragments during piercing (early rendering of fragments):

```javascript
// Gateway instantiation
// Piercing styles are only necessary for eager-rendering or piercing, to make sure the fragment
// is placed in the right position and there is no content-layout-shift, once the legacy
// application is bootstrapped
const gateway = new FragmentGateway({
	prePiercingStyles: `<style id="fragment-piercing-styles" type="text/css">
      web-fragment-host[data-piercing="true"] {
        position: absolute;
        z-index: 1;
      }
    </style>`,
});
```

Afterwards, one or more fragments can be registered with the gateway using the `registerFragment` method.

For example a shopping cart application fragment hosted remotely and being fetched, can be registered like this:

```javascript
gateway.registerFragment({
	fragmentId: 'cart',
	piercingClassNames: ['cart'],
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	endpoint: 'https://mycart.example.com',
});
```

## Running the gateway in a Service Worker

An application that is served from a static host, with no server or edge runtime to run middleware in, can run the gateway in a [Service Worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API) instead.
The Service Worker intercepts the browser's requests and pierces fragments into the application's pages, just like the server-side middleware does.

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

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
	event.respondWith(middleware(event.request, () => fetch(event.request)));
});
```

Bundle the Service Worker with a bundler that resolves the `browser` export condition, such as Vite: the gateway rewrites HTML with a WebAssembly build of `HTMLRewriter`, which the bundler emits as an asset.

Keep in mind how a Service Worker differs from a server-side gateway:

- **The first visit isn't served by the Service Worker.** A Service Worker only handles requests once it controls the page, so the page that registers it is served by the static host as is. Initialize Web Fragments only once the Service Worker controls the page, for example:

  ```javascript
  import { initializeWebFragments } from 'web-fragments';

  if (navigator.serviceWorker.controller) {
  	initializeWebFragments();
  } else {
  	navigator.serviceWorker
  		.register('/sw.js', { type: 'module' })
  		.then(() => navigator.serviceWorker.ready)
  		.then(() => location.reload());
  }
  ```

- **The browser fetches the fragments.** A fragment endpoint on another origin must allow [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) requests from the application's origin, including the `x-forwarded-host`, `x-forwarded-proto` and `x-fragment-mode` request headers (and any `additionalHeaders`) that the gateway adds. Cookies are only sent to an endpoint on the application's origin.
- **Redirects from a fragment endpoint are followed** for soft navigations and assets, since a Service Worker can't pass them on to the page.
- **Search engines and other clients without JavaScript don't see the fragments**, since only browsers run the Service Worker.

## Requirements and conventions

A typical fragment has two kinds of url patterns which you need to configure in `routePatterns` of a web fragment configuration:

- The routable url pattern — navigating to a url matching this pattern with the browser should invoke a fragment
- The asset url pattern — a pattern which uniquely identifies static assets of a fragment belonging to a particular fragment. We recommend using `/_fragment/<fragment-id>/` prefix to ensure uniqueness.

### How requests are matched to fragments

The gateway serves a request from the first registered fragment whose `routePatterns` match the request's path and search params. A request that matches no fragment is served by the app shell.

When the patterns of several fragments match, a request can pick one of them by naming it in the `X-Web-Fragment-Id` header. `<web-fragment>` sends its `fragment-id` in this header with the soft navigation requests it makes. If the header names none of the matching fragments, the gateway serves the request from the first one registered and logs a warning, since the request may be served by the wrong fragment. To fix it, make the route patterns of these fragments not overlap.

### Form submissions and other navigations with a request body

A hard navigation that isn't a `GET` or `HEAD`, such as a `<form method="post">` submitted without JavaScript, goes to the app shell with its request body, also when its URL matches the route of a piercing fragment. The app shell owns the document, so it handles the submission, just like it would without Web Fragments. The gateway then pierces each fragment with a `GET` of the same URL, without the body.

This follows the precedent of `<iframe>`: when the browser submits a form to a page, the page's server gets the `POST`, and every `<iframe>` in the page that comes back loads its own document with a `GET`. A `<web-fragment>` behaves the same way.

This is what a multi-page app, such as a CMS that reloads the page on every form submission, needs:

```html
<!-- in the app shell's page at /blog/hello, where the fragment registered for '/blog/:_*' is pierced -->
<form method="post" action="/blog/hello">…</form>
```

The app shell handles the `POST`, and a POST-redirect-GET works as usual: when the app shell answers with a redirect, the gateway passes it to the browser and pierces the fragment when the browser follows it.

A fragment that submits its own forms should do it from its JavaScript with `fetch()`. Requests that a fragment makes with `fetch()` aren't navigations, so the gateway sends them to the fragment endpoint with their body. A fragment form that is submitted before the fragment's JavaScript has loaded is a navigation, so it goes to the app shell. Until the fragment's JavaScript has loaded, keep such forms disabled.

#### Possible future support for fragment form submissions

If apps need fragment forms that work without JavaScript, the gateway could support them with a POST-redirect-GET to a fragment: the form posts to a URL that the gateway sends only to the fragment endpoint, the fragment handles the submission and answers with a `303` redirect back to the page, and the browser's `GET` of the page pierces the fragment as usual. This isn't planned yet. If your app needs it, or you have another use case for navigations with a request body, please tell us about it in [issue #368](https://github.com/web-fragments/web-fragments/issues/368).

### Requests that a fragment makes with `fetch()`

Requests that a fragment's JavaScript makes with `fetch()`, `XMLHttpRequest` or `EventSource` are data requests. The gateway sends them to the fragment endpoint whose `routePatterns` match, and passes the response body back unchanged, whatever its `Content-Type`: JSON, a stream of Server-Sent Events, or html. Their headers are handled like those of the fragment's assets.

```js
// in the fragment, with '/_fragment/products/:_*' in the fragment's routePatterns
const response = await fetch('/_fragment/products/api/list');
const products = await response.json(); // the body that the fragment endpoint sent
```

Only the soft navigations of `<web-fragment>`, which send the `X-Fragment-Mode: embedded` header, get the `<html>`, `<head>` and `<body>` tags of their html rewritten into `<wf-html>`, `<wf-head>` and `<wf-body>`. A data request and a soft navigation to the same URL can get different responses, and several fragments can match the same URL, so the gateway adds `Vary: Sec-Fetch-Dest, X-Fragment-Mode, X-Web-Fragment-Id` to both.

### Caching and revalidation of pierced pages

A page with a pierced fragment combines the app shell's html with the fragment's, so the app shell's `ETag` and `Last-Modified` don't describe it. The gateway doesn't send them with the page, and it sends the app shell request without the `If-None-Match`, `If-Modified-Since`, `Range` and `If-Range` headers, so that it always gets the app shell's full html to pierce the fragment into. Browsers then load the page again instead of revalidating it, and always get the current version of the fragment. Responses that the gateway doesn't pierce keep their validators.

The page keeps the app shell's other headers, including `Cache-Control`, so a page cached for a long time keeps its fragment for that long too.

To drop those request headers, the web middleware calls `next()` with the request to send to the app shell. Cloudflare Pages' `next()` and the Node.js middleware use it already. If your `next()` fetches the original request itself, make it use the request it's given:

```js
export default {
	fetch(request, env) {
		return middleware(request, (shellRequest = request) => env.ASSETS.fetch(shellRequest));
	},
};
```

### Compressed responses from an `endpoint` function

A fragment's `endpoint` can be a function with the signature of `fetch()`, for example one that wraps `fetch()` to rewrite the url or add headers. `fetch()` decodes a compressed response, but keeps its `Content-Encoding` and `Content-Length` headers. Outside of Cloudflare Workers, the gateway drops those headers from a `gzip` or `deflate` response when the body is already decoded.

The gateway can't tell yet whether a `br` body is still encoded. If your `endpoint` function wraps `fetch()` and the fragment's server answers with `br`, drop the headers yourself:

```js
async function cartEndpoint(request, init) {
	const { pathname, search } = new URL(request.url);
	const response = await fetch(new URL(pathname + search, 'https://mycart.example.com'), {
		...init,
		headers: request.headers,
	});
	const decoded = new Response(response.body, response);
	decoded.headers.delete('content-encoding');
	decoded.headers.delete('content-length');
	return decoded;
}
```

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
