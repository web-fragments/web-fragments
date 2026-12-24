---
title: 'Gateway'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-08
---

## What is the Fragments Gateway

The fragment gateway enables web fragments and the application containing them to live on a single origin.
Operating the micro-frontend deployment on a single origin avoid configuration overhead and performance issues of cross-origin requests.

The gateway routes all requests from the browser to the right destination — either the existing application, fragment endpoints, or both.

The fragment gateway is implemented as a lightweight middleware that is compatible with both Node.js or Web based request/response APIs. See [Deploying the gateway](/documentation/deployment) for where it can run.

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

## Installing the middleware

The gateway runs in front of your application as middleware. [Deploying the gateway](/documentation/deployment) compares where it can run.

In runtimes with the fetch API, such as Cloudflare Workers, Netlify Edge Functions or Vercel Routing Middleware, use `getWebMiddleware()`:

```javascript
import { getWebMiddleware } from 'web-fragments/gateway';

const middleware = getWebMiddleware(gateway);

// in your platform's request handler: next() fetches the request from your application
const response = await middleware(request, next);
```

In Node.js servers, such as Express or Connect, use `getNodeMiddleware()`:

```javascript
import express from 'express';
import { getNodeMiddleware } from 'web-fragments/gateway/node';

const app = express();
app.use(getNodeMiddleware(gateway));
```

When you can't run middleware, `getWebMiddleware()` can also run in the browser, in a [Service Worker](/documentation/service-worker).

## Requirements and conventions

A typical fragment has two kinds of url patterns which you need to configure in `routePatterns` of a web fragment configuration:

- The routable url pattern — navigating to a url matching this pattern with the browser should invoke a fragment
- The asset url pattern — a pattern which uniquely identifies static assets of a fragment belonging to a particular fragment. We recommend using `/_fragment/<fragment-id>/` prefix to ensure uniqueness.

### Route patterns

Each entry of `routePatterns` is a pattern for the path, optionally followed by `?` and search params whose values are patterns too. Patterns match case-insensitively, and a path matches with or without a trailing slash.

| Pattern                     | Matches                                          |
| --------------------------- | ------------------------------------------------ |
| `/cart`                     | `/cart`                                          |
| `/cart/:_*`                 | `/cart` and everything below it                  |
| `/cart/:_+`                 | everything below `/cart`                         |
| `/products/:id`             | `/products/42`, but not `/products/42/reviews`   |
| `/products/:id(\\d+)-:slug` | `/products/42-blue-shoes`                        |
| `/search?q=:term`           | `/search?q=shoes`, also with other search params |

The syntax is the one of the built-in [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API#pattern_syntax) API, which the gateway uses to match patterns. The names of parameters don't matter, since the gateway doesn't pass their values on. The `?` modifier (`/:id?`) isn't available, since the first `?` starts the search params: use two patterns instead.

#### Patterns that require special care

Some less common patterns need to be written slightly differently. `registerFragment()` throws an error for them that says what to change.

Most of them need it to keep your gateway fast and available. `URLPattern` can try very many ways to split a path between the parts of such a pattern, so matching a single long, crafted path can take from a fraction of a second to practically forever. The gateway can't handle other requests on that thread in the meantime, so a few such requests could slow it down or stall it, which is a denial-of-service (DoS) attack, like [CVE-2024-45296](https://github.com/advisories/GHSA-9wv6-86v2-598j) in path-to-regexp. These patterns are marked as slow below.

The others aren't about performance: `URLPattern` either throws an error for them, or would match more paths than you might expect.

Here's how to write each of them (the backslashes are doubled, like in a JavaScript string):

| <div style="min-width: 12rem">Requires special care</div>                        | Example                                            | Write it as                                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Several parameters in a path segment that can match any text**<br>Slow         | `/:from-:to`<br>`/:name.:ext`                      | `/:from([^\\/\\-]+)-:to`<br>`/:name([^\\/.]+).:ext`                                  |
| **Several parts that match any number of path segments**<br>Slow                 | `/:_*/cart/:_*`<br>`/(.*)/cart/(.*)`<br>`/:a+/:b*` | `/cart/:_*` and `/:path(.+\\/cart\|.+\\/cart\\/.+)`<br>`/(.*\\/cart\\/.*)`<br>`/:a+` |
| **Parameters without text between them**<br>Slow                                 | `/:year{:month}`                                   | one parameter: `/:date`                                                              |
| **Repeating only a part of a path segment**<br>Slow                              | `/cart{-:id}*`                                     | two patterns: `/cart` and `/cart-:id`                                                |
| **Repeating a custom regular expression**<br>Can be slow                         | `/:tab(all\|new)*`                                 | one pattern per depth, like `/` and `/:tab(all\|new)`                                |
| **A parameter name that's used twice**<br>Throws an error                        | `/:id/to/:id`                                      | `/:id/to/:id2`                                                                       |
| **`/` or `-` that isn't escaped in `[...]`**<br>Throws an error                  | `/:name([^/]+)`<br>`/:name([a-z-]+)`               | `/:name([^\\/]+)`<br>`/:name([a-z\\-]+)`                                             |
| **Just dots before a parameter**<br>Matches more paths                           | `/.:name`                                          | `/:name(\\.[^\\/]+)`                                                                 |
| **`$` or an accented letter right after a parameter name**<br>Matches more paths | `/:price$`                                         | `/:price\\$`                                                                         |

With `/:from([^\\/\\-]+)-:to`, the first value can't contain a `-`, so `/a-b-c` matches as `a` and `b-c`, and a path segment that starts with `-` doesn't match. If that's too strict, for example because the text between the parameters is longer (`/:from-to-:to`) and the first value can contain its first character, match the whole path segment with one parameter (`/:trip`).

If you write such a regular expression yourself, it also has to exclude the text next to the other parameter: write `/:id([a-z]+)-:slug` rather than `/:id([a-z\\-]+)-:slug`. Otherwise, the paths could be slow to match again. Other than that, custom regular expressions aren't checked, so avoid ones that can match the same text in several ways, such as `(a+)+`, for the same reason. For search params, they're matched with the percent-encoded value: to allow spaces, use `/search?q=:term([\\w%]*)`.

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

Requests that a fragment's JavaScript makes with `fetch()`, `XMLHttpRequest` or `EventSource` are data requests. The gateway sends them to the fragment endpoint whose `routePatterns` match (`EventSource` requests can also [name their fragment](#websockets-eventsource-and-beacons)), and passes the response body back unchanged, whatever its `Content-Type`: JSON, a stream of Server-Sent Events, or html. Their headers are handled like those of the fragment's assets.

```js
// in the fragment, with '/_fragment/products/:_*' in the fragment's routePatterns
const response = await fetch('/_fragment/products/api/list');
const products = await response.json(); // the body that the fragment endpoint sent
```

Only the soft navigations of `<web-fragment>`, which send the `X-Fragment-Mode: embedded` header, get the `<html>`, `<head>` and `<body>` tags of their html rewritten into `<wf-html>`, `<wf-head>` and `<wf-body>`. A data request and a soft navigation to the same URL can get different responses, and several fragments can match the same URL, so the gateway adds `Vary: Sec-Fetch-Dest, X-Fragment-Mode, X-Web-Fragment-Id` to both.

### WebSockets, `EventSource` and beacons

A fragment often connects to its own server with a path, such as `/updates`:

```js
// in the cart fragment
const socket = new WebSocket('/updates');
```

On its own server, that reaches the cart. Inside a host, the path alone doesn't say who opened the socket: the host or another fragment can use `/updates` too. Set `urlTagging` in the fragment's gateway config to send these requests to the fragment's `endpoint`, whatever their path:

```js
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	endpoint: 'https://mycart.example.com',
	urlTagging: 'path',
});
```

`<web-fragment>` then adds the fragment's id to the URL that the browser requests, and the gateway removes it. The fragment's code and server don't see it, and `socket.url` is the URL that the fragment asked for. This also makes the default paths of tools and libraries work, for example of Vite's hot reload.

| `urlTagging` | The browser requests             | Good to know                                                                                                                |
| ------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `'path'`     | `/__wf/_/ws/cart/updates`        | A proxy or CDN needs only one rule for all sockets. The browser doesn't send cookies whose `Path` is limited to `/updates`. |
| `'query'`    | `/updates?__wf-fragment-id=cart` | Keeps those cookies, but sockets can be at any path.                                                                        |
| not set      | `/updates`                       | The path decides, as for other requests.                                                                                    |

The option covers `WebSocket`, `EventSource` and `navigator.sendBeacon()`, because these can't carry the `X-Web-Fragment-Id` header. With `'path'`, the last two use `/__wf/_/http/cart/`. It changes only requests to the page's own origin. Those to other origins, and those under `/__wf/`, stay as they are.

A request that names a fragment that isn't registered, or that has no `urlTagging`, gets a `404`.

A complete example, for Node.js and Cloudflare Workers, is in the [live chat sample](https://github.com/web-fragments/web-fragments/tree/main/samples/live-chat).

#### WebSockets on Node.js

Node.js doesn't pass WebSocket handshakes to middleware. Call the gateway middleware's `upgrade()` method in the server's `'upgrade'` listener:

```js
const webFragments = getNodeMiddleware(gateway);
const app = express();
app.use(webFragments);

const server = http.createServer(
	// needs Node.js 22.21 or 24.9, older versions ignore it
	{ shouldUpgradeCallback: (request) => request.headers.upgrade?.toLowerCase() === 'websocket' },
	app,
);

// optional: your app's own WebSockets, here with the ws package
const appSockets = new WebSocketServer({ noServer: true, path: '/ws' });

server.on('upgrade', (request, socket, head) => {
	if (webFragments.upgrade(request, socket, head)) return; // a fragment's WebSocket

	if (appSockets.shouldHandle(request)) {
		appSockets.handleUpgrade(request, socket, head, (ws) => appSockets.emit('connection', ws, request));
		return;
	}
	socket.destroy(); // nobody wants it
});
server.listen(3000);
```

- `upgrade()` returns `true` if the gateway handles the handshake: those with a fragment's id in the URL, and all those under `/__wf/`. There, `/__wf/<fragmentId>/` reaches the fragment with that id, whatever its `routePatterns`, and an unknown id gets a `404`. Your app has to handle or close all others, otherwise the browser keeps waiting.
- Handle all of the server's WebSockets in this one listener. Node.js calls every `'upgrade'` listener for every handshake, so `new WebSocketServer({ server })` would interfere with the fragments' sockets.
- With an `'upgrade'` listener, Node.js also passes it requests that merely offer another protocol, such as `Upgrade: h2c`. `shouldUpgradeCallback` keeps those as normal requests.
- If the fragment refuses the handshake, the browser gets its answer. If the fragment's server can't be reached, it gets a `502`, and if that server doesn't answer within 5 minutes, a `504`.
- A fragment whose `endpoint` is a function gets a `501`, because `fetch()` in Node.js doesn't support WebSockets. Use a URL as the `endpoint`.

#### WebSockets on Cloudflare Workers

The web middleware connects WebSockets without extra code, also when the `endpoint` is a function. If the fragment is a Worker too, use a service binding to it. The fragment then decides itself where its sockets live, usually in a [Durable Object](https://developers.cloudflare.com/durable-objects/best-practices/websockets/):

```js
import { env } from 'cloudflare:workers';

gateway.registerFragment({
	fragmentId: 'chat',
	routePatterns: ['/chat/:_*'],
	endpoint: (request, init) => env.CHAT.fetch(new Request(request, init)),
	urlTagging: 'path',
});
```

A handshake without an id in its URL goes to the fragment whose `routePatterns` match its path. On Node.js, `upgrade()` leaves those to your app.

#### WebSockets with a Service Worker gateway

WebSocket handshakes never reach a Service Worker. With `urlTagging`, a fragment's WebSockets therefore connect to its `endpoint` directly, see [Service Worker gateway](/documentation/service-worker#websockets).

#### Security

- With `urlTagging`, a client can reach every path of the fragment's `endpoint` through the gateway, not only the `routePatterns`. Don't use it for a server with paths that must stay private.
- The id in the URL says where a request goes, not who sent it. Anyone can send such a request, so the fragment's server has to authenticate it.
- Browsers let any website open a WebSocket to your host, with the user's cookies. The fragment's server should check that the `Origin` header is the host's origin.
- On Node.js, handshakes skip your app's middleware, including authentication and rate limits.
- The `connect-src` of the host page's Content Security Policy doesn't apply to a fragment's sockets. The policy in the fragment's `iframeHeaders` does.

#### Limits

- `fetch()` and `XMLHttpRequest` calls are still routed by path. Libraries that start with HTTP requests and then switch to a WebSocket, such as Socket.IO, also need a matching route pattern.
- WebSockets opened in a Web Worker aren't tagged ([issue #447](https://github.com/web-fragments/web-fragments/issues/447)).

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
