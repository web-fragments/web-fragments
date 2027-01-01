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

The `endpoint` is the origin of the fragment's server: an `http:` or `https:` URL without a path, query, hash, username or password. The gateway adds the path and query of each request itself, and logs a warning if the `endpoint` contains anything else. This will be an error in 1.0. To send requests to a different path, or to choose the origin for each request, use an [endpoint function](#endpoint-functions).

### Endpoint functions

The `endpoint` can also be a function. The gateway calls it with each request for the fragment, and it returns one of these, or a promise of it.

**A string: send the request to this origin.** The gateway adds the path and query of the request, as it does for a string `endpoint`:

```js
gateway.registerFragment({
	fragmentId: 'generated-apps',
	routePatterns: ['/_generated/:appId/:_*'],
	endpoint: (request) => lookUpAppOrigin(request), // 'https://app-42.example.com'
});
```

The string must be an origin. Anything else, such as a URL with a path, is an error.

**A `Request`: send this request.** Use it to change the path, for example:

```js
function cartEndpoint(request) {
	const { pathname, search } = new URL(request.url);
	return new Request(new URL(`/apps/cart${pathname}${search}`, 'https://shop.example.com'), request);
}
```

The method, the body and the visitor's headers, such as cookies, are sent only if you build the `Request` from the one that the function received, as above.

In a [Service Worker](/documentation/service-worker), this example works only for requests without a body. Depending on the browser and the HTTP version, a request with a body, such as a `POST`, fails or arrives without it. Read the body first there, and pass it on:

```js
async function cartEndpoint(request) {
	const { pathname, search } = new URL(request.url);
	const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
	return new Request(new URL(`/apps/cart${pathname}${search}`, 'https://shop.example.com'), {
		method: request.method,
		headers: request.headers,
		body: hasBody ? await request.blob() : undefined,
		signal: request.signal,
	});
}
```

**A `Response`: the answer to the request.** The gateway doesn't send a request, so a function with the signature of `fetch()` works too:

```js
async function generatedAppEndpoint(request) {
	const html = await loadGeneratedApp(request);
	return new Response(html, { headers: { 'content-type': 'text/html' } });
}
```

If the function throws, or returns anything else, the gateway calls the fragment's `onEndpointFetchError`, as when a request to the fragment's server fails.

A few things to know when the function returns a string or a `Request`:

- **Pick the origin from a list you control** when it depends on the request, for example on a path segment or a header. Otherwise a visitor could make the gateway send requests to any server, including ones that only the gateway can reach.
- **The gateway passes redirects on to the browser**, and doesn't follow them, even if the `Request` has `redirect: 'follow'`, which is the default. A `Request` with `redirect: 'error'` is an error. A gateway in a Service Worker [handles them differently](/documentation/service-worker).
- **A string sends the visitor's headers, including cookies and `Authorization`.** A `Request` sends them only if you copy them, as `new Request(url, request)` does. To hold a header back, delete it before you return:

```js
gateway.registerFragment({
	fragmentId: 'weather',
	routePatterns: ['/_fragment/weather/:_*'],
	endpoint: (request) => {
		request.headers.delete('cookie'); // someone else runs this server
		return 'https://widgets.example.com';
	},
});
```

- **The gateway's own headers are sent with both:** `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Fragment-Mode`, `Sec-Fetch-Dest` and the `additionalHeaders` of the middleware. This means that `additionalHeaders` go to every server that the function picks. If a `Request` already has one of these headers, its value is kept. If one is missing, the gateway copies it from the request that the function received, so delete it there to hold it back. The gateway always sets `Accept-Encoding` itself, to what the client accepts, because [it doesn't change the encoding of the response](#compression) that the client gets.
- **Clone the request before you read its body.** A body can be read only once, and the gateway still has to send it:

```js
async function uploadEndpoint(request) {
	// other requests of the fragment, such as for its html, have no body
	if (request.method !== 'POST') return 'https://us.example.com';

	const { region } = await request.clone().json();
	return region === 'eu' ? 'https://eu.example.com' : 'https://us.example.com';
}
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

### Development mode

Both functions create a middleware that runs in production mode, unless you opt in to development mode:

```javascript
// Vite, also with the Cloudflare plugin
const middleware = getWebMiddleware(gateway, { mode: import.meta.env.DEV ? 'development' : 'production' });
```

```javascript
// Node.js, with NODE_ENV=development set on your machine
app.use(getNodeMiddleware(gateway, { mode: process.env.NODE_ENV === 'development' ? 'development' : 'production' }));
```

Development mode helps you find mistakes:

- **When a fragment fails to load** and has no [`onEndpointFetchError`](#errors-of-a-fragment-endpoint), the page shows the fragment's endpoint, the request, and the body of the error response or a stack trace. In production mode it shows a generic message, and the server log says why the fragment failed.
- **When the app shell has a [second bound `<web-fragment>`](/documentation/elements#showing-a-fragment-more-than-once)** for the same fragment, the page shows the error that production mode only logs on the server.

Don't deploy an app in development mode, because every visitor can see these details.

## Requirements and conventions

A typical fragment has two kinds of url patterns which you need to configure in `routePatterns` of a web fragment configuration:

- The routable url pattern — navigating to a url matching this pattern with the browser should invoke a fragment
- The asset url pattern — a pattern which uniquely identifies static assets of a fragment belonging to a particular fragment, such as `/_fragment/<fragment-id>/:_*`. You don't need one for assets in the fragment's own directory.

### A fragment's own directory

Everything under `/__wf/<fragmentId>/` belongs to the fragment with that id: assets, `fetch()` and `XMLHttpRequest` calls, and [WebSockets](#websockets-eventsource-and-beacons). The gateway routes it there without a route pattern:

```js
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	routePatterns: ['/shop/:_*'], // /__wf/com.example.cart/ is included
	endpoint: 'https://mycart.example.com',
});
```

- The fragment's server gets the path unchanged, so it has to serve its files under `/__wf/com.example.cart/` too.
- A page or file that's opened by itself, for example with a link to `/__wf/com.example.cart/invoice.pdf`, comes from the fragment unchanged. It isn't pierced into the app shell.
- The id has to match the directory exactly, including upper and lower case. If the gateway doesn't know the id, it answers with a `404`.
- Route patterns don't apply there. `registerFragment()` warns about a pattern that names the directory of another id.
- Files directly in `/__wf/`, and everything under `/__wf/_/`, are reserved for Web Fragments. `registerFragment()` warns about patterns for them too.
- If you run several gateways one after the other, for example a Service Worker in front of a server, the first one has to know every fragment, because it doesn't pass on requests for unknown ids.

A fragment id follows the rules of domain names:

- It has only lowercase letters, digits, `-` and `.`.
- Each part between dots starts and ends with a letter or digit, and has at most 63 characters. The whole id has at most 253.
- To keep it unique, start it with a domain that you control, in reverse order, such as `com.example.cart`.

`registerFragment()` throws an error for an id that doesn't start with a letter or digit. It warns about ids that break the other rules for characters and length, which will be an error in 1.0.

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

A request under `/__wf/<fragmentId>/` goes to [the fragment with that id](#a-fragments-own-directory). The gateway serves any other request from the first registered fragment whose `routePatterns` match the request's path and search params. A request that matches no fragment is served by the app shell.

When the patterns of several fragments match, a request can pick one of them by naming it in the `X-Web-Fragment-Id` header. `<web-fragment>` sends its `fragment-id` in this header with the soft navigation requests it makes, and with the fragment's own same-origin `fetch()` and `XMLHttpRequest` calls. If the header names none of the matching fragments, the gateway serves the request from the first one registered and logs a warning, since the request may be served by the wrong fragment. To fix it, make the route patterns of these fragments not overlap.

The header only chooses among the fragments whose patterns match: it never routes a request to a fragment on its own. It is a routing hint, not authentication. Any client can send it, so fragment endpoints must authenticate and authorize requests themselves, as for any other request. Fragment endpoints receive the header, so an endpoint on another origin that browsers fetch directly must allow `X-Web-Fragment-Id` in its CORS configuration (`Access-Control-Allow-Headers`).

### Reserved response headers

The `X-Web-Fragment` response header, and every response header that starts with `X-Web-Fragment-`, are reserved for the gateway, which uses them to tell the browser about a fragment. The gateway drops them from the responses of fragment endpoints and of `onEndpointFetchError`, also when they are listed in `forwardFragmentHeaders`. Pick another name for your own headers, for example `X-Cart-Version`.

### Errors of a fragment endpoint

When a fragment endpoint answers with a 4xx or 5xx status, `onEndpointFetchError` can replace its response, both on a page that the fragment is pierced into and on a soft navigation of `<web-fragment>`:

```js
gateway.registerFragment({
	fragmentId: 'cart',
	// ...
	onEndpointFetchError: (request, responseOrError) => {
		const notFound = responseOrError instanceof Response && responseOrError.status === 404;
		return {
			response: new Response(notFound ? '<p>This cart does not exist.</p>' : '<p>The cart is unavailable.</p>', {
				headers: { 'content-type': 'text/html' },
			}),
		};
	},
});
```

The fragment shows the html of `onEndpointFetchError` as is, whether it's pierced or fetched by `<web-fragment>`. After a soft navigation, `<web-fragment>` also dispatches an [`error` event](/documentation/elements#load-and-error-events) if the status isn't `200`, so answer with a `200` status, as above, if the app doesn't need to know about the failure.

`<web-fragment>` makes soft navigations with `fetch()`, so [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) usually blocks a redirect to a login page on another origin, and the fragment stays empty. If your `onEndpointFetchError` redirects a `401`, check for the `X-Fragment-Mode: embedded` request header, which only soft navigations send to it, and answer with html instead, for example a link to the login page.

Without an `onEndpointFetchError`, the gateway shows a default error message in place of the fragment, also the same in both cases. It depends on the `mode` of the middleware:

- `development`: the fragment's id and endpoint, the request, and the status of the endpoint's response with its headers and body in collapsed code blocks (without the values of cookies), or the error with its stack trace.
- `production`: a generic message for end users, without any of these details.

`production` is the default. To see the details while you develop your application, turn on [development mode](#development-mode).

The default error message replaces the endpoint's response, so it doesn't have that response's headers. If the browser needs some of them, list them in `forwardFragmentHeaders`. For example, an endpoint may end a session with a `Set-Cookie` header when it answers with a `401`:

```js
gateway.registerFragment({
	fragmentId: 'cart',
	// ...
	forwardFragmentHeaders: ['set-cookie'],
});
```

This also adds the listed headers of successful responses to the pages that the fragment is pierced into. Headers that describe the replaced body, such as `Content-Type` and `ETag`, are never kept. The response of your own `onEndpointFetchError` has only the headers that you give it.

| Request                                         | 4xx or 5xx response                                  | The endpoint can't be reached                        |
| ----------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------- |
| Pierced page                                    | `onEndpointFetchError`, or the default error message | `onEndpointFetchError`, or the default error message |
| Soft navigation                                 | `onEndpointFetchError`, or the default error message | `onEndpointFetchError`, or the default error message |
| Assets, and a fragment's own `fetch()` requests | the response of the endpoint                         | `onEndpointFetchError`, or the default error message |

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

Requests that a fragment's JavaScript makes with `fetch()`, `XMLHttpRequest` or `EventSource` are data requests. The gateway sends them to the fragment whose [directory](#a-fragments-own-directory) they're in, or whose `routePatterns` match, and passes the response body back unchanged, whatever its `Content-Type`: JSON, a stream of Server-Sent Events, or html. Their headers are handled like those of the fragment's assets. `EventSource` requests, WebSockets and beacons [name their fragment in the url](#websockets-eventsource-and-beacons), so they reach it on any path.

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
navigator.sendBeacon('/log', 'left the page');
```

These requests always reach the fragment's own `endpoint`, whatever their path, even if the host or another fragment uses the same path. That covers `WebSocket`, `EventSource` and `navigator.sendBeacon()`. They can't carry the `X-Web-Fragment-Id` header, so `<web-fragment>` adds the fragment's id to the URL that the browser requests, and the gateway removes it. The fragment's code and its server don't see it: `socket.url` ends with `/updates`, and that's also what the server gets.

You only need to configure something on [Node.js](#websockets-on-nodejs), or if the default URL doesn't suit your app. The `requestTagging` option says where the id goes:

```js
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
	endpoint: 'https://mycart.example.com',
	requestTagging: 'query', // the default is 'path'
});
```

| `requestTagging`   | The browser requests             | Good to know                                                        |
| ------------------ | -------------------------------- | ------------------------------------------------------------------- |
| `'path'` (default) | `/__wf/_/request/cart/updates`   | A proxy or CDN needs only one rule for the sockets of all fragments |
| `'query'`          | `/updates?__wf-fragment-id=cart` | Keeps cookies with a `Path`, but sockets can be at any path         |

With `'path'`, the browser doesn't send cookies that are limited to another path, such as `Set-Cookie: room=1; Path=/updates`. Cookies with `Path=/` work with both. So if a WebSocket of the fragment needs such a cookie, widen the cookie's path or use `'query'`.

Only requests to the page's own origin get the id. Those to other origins stay as they are, and so do those under `/__wf/`, such as `new WebSocket('/__wf/com.example.cart/updates')`, which already name their fragment. A request that names a fragment that isn't registered gets a `404`.

#### A fragment can't use the host's sockets

`new WebSocket('/updates')` in a fragment never connects to the host's `/updates`. A fragment that needs it couldn't run on its own. If a fragment needs live data from the host, let the fragment's own server provide it, or pass it on in the browser, for example with a [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel):

```js
// in the host
const channel = new BroadcastChannel('prices');
const socket = new WebSocket('/prices');
socket.addEventListener('message', ({ data }) => channel.postMessage(data));

// in the fragment
new BroadcastChannel('prices').addEventListener('message', ({ data }) => showPrice(data));
```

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

- `upgrade()` returns `true` if the gateway handles the handshake: those with a fragment's id in the URL, including all those in a [fragment's directory](#a-fragments-own-directory). An unknown id gets a `404`. Your app has to handle or close all others, otherwise the browser keeps waiting.
- Handle all of the server's WebSockets in this one listener. Node.js calls every `'upgrade'` listener for every handshake, so `new WebSocketServer({ server })` would interfere with the fragments' sockets.
- With an `'upgrade'` listener, Node.js also passes it requests that merely offer another protocol, such as `Upgrade: h2c`. `shouldUpgradeCallback` keeps those as normal requests.
- If the fragment refuses the handshake, the browser gets its answer. If the fragment's server can't be reached, it gets a `502`, and if that server doesn't answer within 5 minutes, a `504`.
- If the fragment's `endpoint` is a function, the gateway calls it with the handshake, which has an `Upgrade: websocket` header, and connects the socket to the origin or `Request` that it returns. A function that returns a `Response` can't connect a WebSocket, because `fetch()` in Node.js doesn't support them, so the browser gets a `501`. To support both, return the origin for handshakes:

  ```js
  gateway.registerFragment({
  	fragmentId: 'cart',
  	routePatterns: ['/_fragment/cart/:_*', '/shop/:_*'],
  	endpoint: (request, init) => {
  		if (request.headers.get('upgrade') === 'websocket') return 'https://mycart.example.com';
  		return fetchCart(request, init); // returns a Response
  	},
  });
  ```

#### WebSockets on Cloudflare Workers

The web middleware connects WebSockets without extra code, also when the `endpoint` is a function. If the fragment is a Worker too, use a service binding to it. The fragment then decides itself where its sockets live, usually in a [Durable Object](https://developers.cloudflare.com/durable-objects/best-practices/websockets/):

```js
import { env } from 'cloudflare:workers';

gateway.registerFragment({
	fragmentId: 'chat',
	routePatterns: ['/chat/:_*'],
	endpoint: (request, init) => env.CHAT.fetch(new Request(request, init)),
});
```

A handshake without an id in its URL goes to the fragment whose `routePatterns` match its path. On Node.js, `upgrade()` leaves those to your app.

#### WebSockets with a Service Worker gateway

WebSocket handshakes never reach a Service Worker. A fragment's WebSockets therefore connect to its server directly, and its beacons go there directly too, see [Service Worker gateway](/documentation/service-worker#websockets-and-beacons).

#### Security

- A client can reach every path of the fragment's `endpoint` through the gateway, not only the `routePatterns`. Treat all paths of a fragment's server as public, and protect the ones that aren't.
- The id in the URL says where a request goes, not who sent it. Anyone can send such a request, so the fragment's server has to authenticate it.
- Browsers let any website open a WebSocket to your host, with the user's cookies. The fragment's server should check that the `Origin` header is the host's origin.
- On Node.js, handshakes skip your app's middleware, including authentication and rate limits.
- The `connect-src` of the host page's Content Security Policy doesn't apply to a fragment's sockets. The policy in the fragment's `iframeHeaders` does.

#### Limits

- `fetch()` and `XMLHttpRequest` calls are still routed by path. Libraries that start with HTTP requests and then switch to a WebSocket, such as Socket.IO, also need a matching route pattern.
- WebSockets opened in a Web Worker don't get the fragment's id, so their path decides where they go ([issue #447](https://github.com/web-fragments/web-fragments/issues/447)).
- A fragment's `navigator` is a proxy of the page's. `navigator.language` and `navigator.share()` work as usual, but calling a native function on it, such as `Navigator.prototype.javaEnabled.call(navigator)`, throws a `TypeError`.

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

### Compression

The gateway stays out of the way of compression. It passes the client's `Accept-Encoding` on to fragment endpoints and to the app shell, and every response that it doesn't change (assets, responses to a fragment's `fetch()` requests, pages without a pierced fragment) reaches the client byte for byte, in whatever encoding it was sent in.

The gateway changes two kinds of responses: the app shell's html when it pierces a fragment into it, and a fragment's html for the soft navigations of `<web-fragment>`. To rewrite html it has to be decoded, and how that happens depends on the runtime.

#### Cloudflare Workers

Nothing to do. The runtime decodes compressed html when the gateway rewrites it. The rewritten html leaves your Worker uncompressed, so that it streams, and Cloudflare compresses it on its way to the client. Cloudflare doesn't do that for a response with `Cache-Control: no-transform`.

In local development, use wrangler 4.176.2 or later, or `@cloudflare/vite-plugin` 2.2.2 or later. Older versions hold compressed responses back until they end.

#### Netlify Edge Functions

Nothing to do. Netlify runs edge functions on Deno, whose `fetch()` decodes `gzip` and `br` responses. The gateway drops the headers that still describe the compressed payload, so responses leave the gateway uncompressed. It asks the app shell and `endpoint` functions for uncompressed html where it's going to rewrite it.

#### Service Workers

Nothing to do. The browser decodes what the gateway fetches, and nothing is compressed between a Service Worker and its page.

#### Node.js

On a Node.js server, use `getNodeMiddleware()` from `web-fragments/gateway/node`. `getWebMiddleware()` works on Node.js too, for platforms that need a function with the signature of the fetch API, such as Vercel Routing Middleware. But `fetch()` on Node.js decodes every compressed response, so everything leaves `getWebMiddleware()` uncompressed, as on Netlify Edge Functions. Bun isn't supported.

`getNodeMiddleware()` doesn't use `fetch()`. It decodes only the html that it rewrites:

- It asks the app shell and the fragment endpoint only for encodings it can decode: `gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15 and later. The client's preferences are kept, minus the encodings the gateway can't decode. For example, a client's `br, dcb;q=0.9, gzip;q=0.5` becomes `br, gzip;q=0.5`.
- A client that sends no `Accept-Encoding` gets uncompressed html, so the gateway sends the app shell and the fragment endpoint no `Accept-Encoding` either.
- It decodes the html, rewrites it, and sends it in the encoding it arrived in, streaming all the way. Html that arrives uncompressed leaves uncompressed. Because the gateway compresses as the html streams, and `br` at a low, fast quality, rewritten html can come out somewhat bigger than the app's own compression made it.
- It adds `Vary: Accept-Encoding` to the response.

If the app shell answers a page that the gateway pierces in an encoding it wasn't asked for and the gateway can't decode, the gateway logs an error and responds with `502 Bad Gateway`. A fragment endpoint that does so is treated as an endpoint that failed, see `onEndpointFetchError`.

The gateway never compresses a response that arrived uncompressed. To compress those, mount compression middleware in front of the gateway, or leave it to a reverse proxy or CDN. Such a layer doesn't compress a response that has a `Content-Encoding` already, so it works side by side with the gateway. Make sure it streams the response instead of buffering it, or pierced pages lose their streaming.

```js
import compression from 'compression';

app.use(compression());
app.use(getNodeMiddleware(gateway));
```

If that layer does a better job than the gateway, for example with a higher compression level, stop the gateway from compressing rewritten html again with `recompressHtml: false`. Rewritten html then leaves the gateway uncompressed, for the layer in front to compress:

```js
app.use(compression());
app.use(getNodeMiddleware(gateway, { recompressHtml: false }));
```

#### Endpoint functions on Node.js

A function that returns a string or a `Request` is all you need in most cases. The gateway sends the request itself, so everything above applies as it does for a string `endpoint`: assets and data pass through byte for byte, and rewritten html stays compressed.

```js
endpoint: (request) => lookUpAppOrigin(request),
```

A function that calls `fetch()` and returns its `Response` is less efficient. `fetch()` on Node.js decodes every compressed response, so assets and data reach the client uncompressed, unless something in front of the gateway compresses them again. The html that the gateway rewrites is still compressed. Call `fetch()` only if the function has to change the response, or if you need [a setting of `fetch()`](#proxies-certificates-and-timeouts-on-nodejs).

`fetch()` also keeps the `Content-Encoding` and `Content-Length` headers of the compressed payload on the response it decoded. The gateway drops them when the function returns the response of `fetch()` itself, and when the body doesn't start with the signature of its `gzip`, `deflate` or `zstd` encoding. One case is left: a function that builds a new response from a `br` response, since nothing tells whether a `br` body is still encoded. Drop the headers yourself there:

```js
async function cartEndpoint(request, init) {
	const { pathname, search } = new URL(request.url);
	const response = await fetch(new Request(new URL(pathname + search, 'https://mycart.example.com'), request), init);
	// a response rebuilt from the one fetch() decoded: say that its body isn't encoded anymore
	const html = (await response.text()).replaceAll('http://localhost', 'https://example.com');
	const headers = new Headers(response.headers);
	headers.delete('content-encoding');
	headers.delete('content-length');
	return new Response(html, { status: response.status, headers });
}
```

#### Proxies, certificates and timeouts on Node.js

The gateway sends the requests to fragments with `node:http` and `node:https`, unless an `endpoint` function answers them itself. They honor the `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` environment variables when Node.js is started with `NODE_USE_ENV_PROXY=1`, as `fetch()` does. They time out after 10 seconds without a connection, or 5 minutes without data, as `fetch()` does.

Settings that apply to `fetch()` only, such as undici's `setGlobalDispatcher()`, don't apply to them. If your fragments use a private certificate authority, start Node.js with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`, or set it in code:

```js
import https from 'node:https';
import tls from 'node:tls';

https.globalAgent.options.ca = [...tls.rootCertificates, myCompanyCa];
```

For anything else, such as other timeouts or a mocked `fetch()` in tests, use an [`endpoint` function](#endpoint-functions) that calls `fetch()`:

```js
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/cart/:_*'],
	endpoint: (request, init) => {
		const { pathname, search } = new URL(request.url);
		// init tells fetch() not to follow redirects, so that they reach the browser
		return fetch(new Request(new URL(pathname + search, 'https://mycart.example.com'), request), init);
	},
});
```

### Iframes

`<web-fragment>` runs the fragment's scripts in a hidden iframe (see [Reframing](/documentation/reframing/)). It loads that iframe from the fragment's url with the `__wf=reframed` query parameter added, for example `/shop/cart?__wf=reframed`. The gateway answers these requests with a tiny stub document, instead of the fragment's page, and `<web-fragment>` removes the parameter from the iframe's location before any of the fragment's scripts run, so the fragment never sees it.

Any other iframe request that matches a fragment's `routePatterns` is passed on to the fragment's endpoint, like its assets, so a fragment can embed its own pages in iframes:

```html
<!-- in the cart fragment, served at /shop/cart -->
<iframe src="/shop/cart/receipt-preview"></iframe>
```

The gateway serves the iframe the fragment's `/shop/cart/receipt-preview` page as is, without the app shell or piercing.

An older `<web-fragment>` doesn't add the `__wf=reframed` parameter, so it fails to load behind a newer gateway. While host pages with an older `<web-fragment>` may still be running, pass the deprecated `stubAllIframes: true` option to `getWebMiddleware` or `getNodeMiddleware`: every iframe of a fragment then gets the stub, as before. The option will be removed in 1.0.

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
