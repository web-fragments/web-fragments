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
	fragmentId: 'com.example.cart',
	piercingClassNames: ['cart'],
	routes: { navigations: ['/shop/:_*'] }, // pages that show the cart; its files are in /__wf/com.example.cart/
	endpoint: 'https://mycart.example.com',
});
```

[Routes](#routes) explains which requests need a pattern.

The `endpoint` is the origin of the fragment's server: an `http:` or `https:` URL without a path, query, hash, username or password. The gateway adds the path and query of each request itself, and logs a warning if the `endpoint` contains anything else. This will be an error in 1.0. To send requests to a different path, or to choose the origin for each request, use an [endpoint function](#endpoint-functions).

### Endpoint functions

The `endpoint` can also be a function. The gateway calls it with each request for the fragment, and it returns one of these, or a promise of it.

**A string: send the request to this origin.** The gateway adds the path and query of the request, as it does for a string `endpoint`:

```js
gateway.registerFragment({
	fragmentId: 'com.example.generated-apps',
	routes: { navigations: ['/_generated/:appId/:_*'], assets: ['/_generated/:appId/:_*'] },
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
	fragmentId: 'com.example.weather',
	routes: { navigations: ['/weather/:_*'] },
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

On Vercel, `next()` doesn't return your application's response, so it needs [a few more lines](/documentation/getting-started#vercel).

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

### Serve the application over https

Serve the application over `https:`, or from `localhost` during development. Browsers send the [`Sec-Fetch-Dest`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Dest) request header only to such addresses, and the gateway uses it to tell a page load from an iframe, a file or a call. At another plain `http:` address, such as `http://192.168.1.20:3000` when you test with a phone, and in Safari before 16.4, the header is missing, and the gateway goes by the other headers of the request:

| Request                                                      | Without `Sec-Fetch-Dest`                                                                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page loads                                                   | Work: a `GET` that accepts `text/html` is a page load                                                                                                                                              |
| The html, `fetch()` and `XMLHttpRequest` calls of a fragment | Work: `<web-fragment>` marks them with headers of its own                                                                                                                                          |
| Files, such as scripts, styles and images                    | Work                                                                                                                                                                                               |
| [Nested iframes](/documentation/glossary#nested-iframe)      | Count as page loads: a nested iframe whose url is in the fragment's `navigations` shows the whole application. Give it a url in [the fragment's own directory](#a-fragments-own-directory) instead |

Caches don't keep page loads and other requests to the same url apart there, so don't put a shared cache in front of such an address.

If a proxy or load balancer in front of the gateway handles `https:`, it can connect to the gateway over plain `http:`, as long as it forwards the `Sec-Fetch-Dest` header.

### Routes

**A request belongs to the fragment that made it, whatever its path.** A fragment works the same on its own server and inside your app: when it calls `fetch('/api/items')`, the call reaches the fragment's server, as it would without the app shell. Two fragments on one page can both call `/api/items`, and each one reaches its own server.

A fragment keeps its files and apis in [its own directory](#a-fragments-own-directory), `/__wf/<fragmentId>/`, which needs no pattern. So its `routes` only list the pages of your app that show it:

```js
gateway.registerFragment({
	fragmentId: 'com.example.shop',
	endpoint: 'https://shop.example.com',
	// its files and apis are in /__wf/com.example.shop/, which needs no pattern
	routes: { navigations: ['/shop/:_*'] },
});
```

| Request                                                                          | Goes to the fragment when                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Anything under `/__wf/com.example.shop/`                                         | always, see [the fragment's directory](#a-fragments-own-directory) |
| The fragment's own `fetch()` and `XMLHttpRequest` calls                          | always, whatever the path                                          |
| A page load, and `<web-fragment>` loading the fragment's html                    | a `navigations` pattern matches                                    |
| Scripts, styles, images and fonts, and `fetch()` calls from outside the fragment | an `assets` pattern matches                                        |

A fragment that shows up on no page of its own needs no `routes` at all. If some of its files can't move into its directory yet, list their path in `assets`, for example while you migrate:

```js
routes: { navigations: ['/shop/:_*'], assets: ['/shop-static/:_*'] },
```

- **An `assets` pattern can't match every path**, such as `/:_*`: nothing says who requested a file, so the fragment would get the files of your app and of all other fragments. `registerFragment()` throws an error for it. A `navigations` pattern can, for a fragment that's on every page.
- **There's no list for data requests.** The gateway doesn't need one, because a fragment's calls say which fragment made them: `<web-fragment>` adds the `X-Web-Fragment-Id` header to the fragment's `fetch()` and `XMLHttpRequest` calls. WebSockets, `EventSource` and `sendBeacon()` can't carry a header, so for now give them urls in the fragment's directory, which needs no pattern.
- **Calls that can't say which fragment made them** go by the `assets` patterns, like files: for example a `fetch()` in a Web Worker. Serve them from the fragment's directory, which needs no pattern.
- **Register every `fragment-id` that a page uses.** A `fetch()` call or soft navigation that names an id that isn't registered gets a `404`, and the `<web-fragment>` fires an `error` event. While a fragment of the gateway still uses the deprecated `routePatterns`, such a request is routed by its path instead, with a warning, so that nothing breaks when you upgrade. To show a fragment twice, use the same `fragment-id` for an unbound copy, or register the second id too, see [Showing a fragment more than once](/documentation/elements/#showing-a-fragment-more-than-once).
- **Fragments shouldn't send requests to each other.** A fragment's call into another fragment's directory still reaches it, but the gateway warns, and it will be a `400` in 1.0. One app that's registered under two ids, with the same `endpoint`, isn't affected, and neither are files that a `<script>` or `<link>` loads.
- **Every path of the fragment's server can be reached through your app**, not only the listed ones, because any client can name a fragment in the `X-Web-Fragment-Id` header that `<web-fragment>` sends. That's the same as deploying the fragment on its own. If a fragment's server has paths that only your app should reach, protect them as you would on a public server.
- **Caches have to keep fragments apart.** A fragment's call to `/api/items` and your app's call to the same url can get different answers. The gateway adds `Vary: X-Web-Fragment-Id` to both answers, which browsers honor, but many CDNs don't. Don't cache such urls in a shared cache, or serve the fragment's calls from its directory.

#### Migrating from `routePatterns`

`routePatterns` is deprecated and will be removed in 1.0. It still works, and `registerFragment()` warns about it. With `routes`, the fragment's own `fetch()` and `XMLHttpRequest` calls reach the fragment whatever their path, also calls to urls of your app, and files are matched only with `assets`. A config can't have both.

1. If the fragment calls urls of your app, for example for the signed-in user, get that data through the fragment's own server instead, or from the host page. A fragment that relies on your app can't run on its own.
2. Replace `routePatterns` with `routes`. Pages go in `navigations`. A pattern that matches every path, such as `/:_*`, goes only in `navigations`: in `assets` it would take every file of your app. Api paths that only the fragment calls need no pattern anymore.
3. Move the fragment's files into its own directory, `/__wf/<fragmentId>/`, where they need no pattern, and give the fragment an id that starts with your domain. Files that can't move yet can keep their old path in `assets` for a while, such as `assets: ['/_fragment/cart/:_*']`. [Rename a fragment](/documentation/naming-fragments#rename-a-fragment) has the steps for changing the id while the files move, also when several apps embed the fragment.

```js
// before
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/shop/:_*', '/_fragment/cart/:_*', '/api/cart/:_*'],
	endpoint: 'https://mycart.example.com',
});

// after: its files and apis are in /__wf/com.example.cart/
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	routes: { navigations: ['/shop/:_*'] },
	endpoint: 'https://mycart.example.com',
});
```

### A fragment's own directory

Everything under `/__wf/<fragmentId>/` belongs to the fragment with that id: assets, `fetch()` and `XMLHttpRequest` calls, and on Cloudflare Workers also WebSockets. The gateway routes it there without a route pattern:

```js
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	routes: { navigations: ['/shop/:_*'] }, // /__wf/com.example.cart/ is included
	endpoint: 'https://mycart.example.com',
});
```

- The fragment's server gets the path unchanged, so it has to serve its files under `/__wf/com.example.cart/` too.
- A page or file that's opened by itself, for example with a link to `/__wf/com.example.cart/invoice.pdf`, comes from the fragment unchanged. It isn't pierced into the app shell.
- The id has to match the directory exactly, including upper and lower case. If the gateway doesn't know the id, it answers with a `404`.
- Route patterns don't apply there. `registerFragment()` throws an error for a pattern in `routes` that names the directory of another id, and warns about one in the deprecated `routePatterns`.
- Files directly in `/__wf/`, and everything under `/__wf/_/`, are reserved for Web Fragments. `registerFragment()` treats patterns for them the same way.
- If you run several gateways one after the other, for example a Service Worker in front of a server, the first one has to know every fragment, because it doesn't pass on requests for unknown ids.

A fragment id follows the rules of domain names:

- It has only lowercase letters, digits, `-` and `.`.
- Each part between dots starts and ends with a letter or digit, and has at most 63 characters. The whole id has at most 253.
- To keep it unique, start it with a domain that you control, in reverse order, such as `com.example.cart`. See [Naming fragments](/documentation/naming-fragments).

`registerFragment()` throws an error for an id that doesn't start with a letter or digit. It warns about ids that break one of the other rules or have no domain, such as `cart`, and about a second fragment with the same id, which it ignores. In 1.0, these warnings will be errors.

### Route patterns

Each entry of `routes.navigations` and `routes.assets` is a pattern for the path, optionally followed by `?` and search params whose values are patterns too. Patterns match case-insensitively, and a path matches with or without a trailing slash.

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

1. A request under `/__wf/<fragmentId>/` goes to [the fragment with that id](#a-fragments-own-directory).
2. A `fetch()` or `XMLHttpRequest` call that names a registered fragment in the `X-Web-Fragment-Id` header goes to that fragment, whatever its path. `<web-fragment>` sends its `fragment-id` in this header with the fragment's own same-origin calls. For a fragment that still uses the deprecated `routePatterns`, the call is matched by its path instead, as before.
3. Any other request goes to the first registered fragment whose patterns match its path and search params: `navigations` for page loads, iframes and the fragment's html, `assets` for everything else, and `routePatterns` for both. A request that matches no fragment is served by the app shell.

When the patterns of several fragments match, the header picks the one it names. If it names none of them, the gateway serves the request from the first one registered and logs a warning, since the request may be served by the wrong fragment. To fix it, make the route patterns of these fragments not overlap.

Without the `Sec-Fetch-Dest` request header, the gateway tells page loads from other requests as described in [Serve the application over https](#serve-the-application-over-https).

The header is a routing hint, not authentication. Any client can send it, so fragment endpoints must authenticate and authorize requests themselves, as for any other request. Fragment endpoints receive the header, so an endpoint on another origin that browsers fetch directly must allow `X-Web-Fragment-Id` in its CORS configuration (`Access-Control-Allow-Headers`).

### Reserved response headers

The `X-Web-Fragment` response header, and every response header that starts with `X-Web-Fragment-`, are reserved for the gateway, which uses them to tell the browser about a fragment. The gateway drops them from the responses of fragment endpoints and of `onEndpointFetchError`, also when they are listed in `forwardFragmentHeaders`. Pick another name for your own headers, for example `X-Cart-Version`.

### Errors of a fragment endpoint

When a fragment endpoint answers with a 4xx or 5xx status, `onEndpointFetchError` can replace its response, both on a page that the fragment is pierced into and on a soft navigation of `<web-fragment>`:

```js
gateway.registerFragment({
	fragmentId: 'com.example.cart',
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
	fragmentId: 'com.example.cart',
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

Requests that a fragment's JavaScript makes with `fetch()`, `XMLHttpRequest` or `EventSource` are data requests. The gateway sends `fetch()` and `XMLHttpRequest` calls to the fragment that made them, whatever their path (see [Routes](#routes)). An `EventSource` can't say which fragment made it, so give it a url in [the fragment's own directory](#a-fragments-own-directory). The gateway passes the response body back unchanged, whatever its `Content-Type`: JSON, a stream of Server-Sent Events, or html. Their headers are handled like those of the fragment's assets.

```js
// in the fragment com.example.products: its own calls need no route pattern
const response = await fetch('/api/products');
const products = await response.json(); // the body that the fragment endpoint sent
```

Only the soft navigations of `<web-fragment>`, which send the `X-Fragment-Mode: embedded` header, get the `<html>`, `<head>` and `<body>` tags of their html rewritten into `<wf-html>`, `<wf-head>` and `<wf-body>`. A data request and a soft navigation to the same URL can get different responses, and several fragments can match the same URL, so the gateway adds `Vary: Sec-Fetch-Dest, X-Fragment-Mode, X-Web-Fragment-Id` to both.

Other responses of a fragment, such as images, scripts and styles, get `Vary: Sec-Fetch-Dest`, because a navigation to the same URL gets the app shell instead. If the fragment endpoint sends its own `Vary` header, the gateway adds to it.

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

Netlify's CDN then compresses text for the client with `br` or `gzip`, and still streams it. It doesn't do that for a response with `Cache-Control: no-transform`, so a fragment's assets with that header reach the client uncompressed.

#### Vercel Routing Middleware

Nothing to do. Routing Middleware runs on Node.js, whose `fetch()` decodes every compressed response, so responses leave the gateway uncompressed, as on Netlify. Vercel's CDN then compresses text for the client with `br` or `gzip`, also with `Cache-Control: no-transform`, and still streams it.

#### Service Workers

Nothing to do. The browser decodes what the gateway fetches, and nothing is compressed between a Service Worker and its page.

#### Node.js

On a Node.js server, use `getNodeMiddleware()` from `web-fragments/gateway/node`. `getWebMiddleware()` works on Node.js too, for platforms that need a function with the signature of the fetch API, such as Vercel Routing Middleware. But `fetch()` on Node.js decodes every compressed response, so everything leaves `getWebMiddleware()` uncompressed. Bun isn't supported.

`getNodeMiddleware()` doesn't use `fetch()`. It decodes only the html that it rewrites:

- It asks the app shell and the fragment endpoint only for encodings it can decode: `gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15 and later. The client's preferences are kept, minus the encodings the gateway can't decode. For example, a client's `br, dcb;q=0.9, gzip;q=0.5` becomes `br, gzip;q=0.5`.
- A client that sends no `Accept-Encoding` gets uncompressed html, so the gateway sends the app shell and the fragment endpoint no `Accept-Encoding` either.
- It decodes the html, rewrites it, and sends it in the encoding it arrived in, streaming all the way. Html that arrives uncompressed leaves uncompressed. Because the gateway compresses as the html streams, and `br` at a low, fast quality, rewritten html can come out somewhat bigger than the app's own compression made it.
- It adds `Vary: Accept-Encoding` to the response.

If the app shell answers a page that the gateway pierces in an encoding it wasn't asked for and the gateway can't decode, the gateway logs an error and responds with `502 Bad Gateway`. A fragment endpoint that does so is treated as an endpoint that failed, see `onEndpointFetchError`.

The gateway never compresses a response that arrived uncompressed. To compress those, mount compression middleware in front of the gateway, or leave it to a reverse proxy or CDN. Such a layer doesn't compress a response that has a `Content-Encoding` already, so it works side by side with the gateway. Make sure it streams the response instead of buffering it, or pierced pages lose their streaming. The `compression` package needs these options for that:

```js
import { constants } from 'node:zlib';
import compression from 'compression';

app.use(
	compression({
		flush: constants.Z_SYNC_FLUSH,
		brotli: { flush: constants.BROTLI_OPERATION_FLUSH },
	}),
);
app.use(getNodeMiddleware(gateway));
```

If that layer does a better job than the gateway, for example with a higher compression level, stop the gateway from compressing rewritten html again with `recompressHtml: false`. Rewritten html then leaves the gateway uncompressed, for the layer in front to compress:

```js
app.use(compression({ flush: constants.Z_SYNC_FLUSH /* ... */ }));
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
	fragmentId: 'com.example.cart',
	routes: { navigations: ['/cart/:_*'] },
	endpoint: (request, init) => {
		const { pathname, search } = new URL(request.url);
		// init tells fetch() not to follow redirects, so that they reach the browser
		return fetch(new Request(new URL(pathname + search, 'https://mycart.example.com'), request), init);
	},
});
```

### Iframes

Two kinds of iframes request a fragment's urls: the reframed iframe that `<web-fragment>` creates, and the nested iframes in the fragment's own content.

#### The reframed iframe

`<web-fragment>` runs the fragment's scripts in a hidden iframe, the [reframed iframe](/documentation/glossary#reframed-iframe) (see [Reframing](/documentation/reframing/)). It loads that iframe from the fragment's url with the `__wf=reframed` query parameter added, for example `/shop/cart?__wf=reframed`. The gateway answers these requests with a tiny stub document, instead of the fragment's page, and `<web-fragment>` removes the parameter from the reframed iframe's location before any of the fragment's scripts run, so the fragment never sees it.

The stub document provides the [fragment realm](/documentation/glossary#fragment-realm), the JavaScript realm that the fragment's scripts run in. Set `fragmentRealmHeaders` to add headers to it. For example, a `Content-Security-Policy` there applies to these scripts:

```js
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	routes: { navigations: ['/shop/cart/:_*'] },
	endpoint: 'https://mycart.example.com',
	fragmentRealmHeaders: { 'Content-Security-Policy': "script-src 'self'" },
});
```

Don't confuse it with `forwardFragmentHeaders`, which passes headers of the fragment's own response on to the page.

#### Nested iframes

A request of a [nested iframe](/documentation/glossary#nested-iframe) that matches the fragment's `navigations` patterns is passed on to the fragment's endpoint, like its assets, so a fragment can embed its own pages:

```html
<!-- in the cart fragment, served at /shop/cart -->
<iframe src="/shop/cart/receipt-preview"></iframe>
```

The gateway serves this nested iframe the fragment's `/shop/cart/receipt-preview` page as is, without the app shell or piercing.

#### Older versions of `<web-fragment>`

An older `<web-fragment>` doesn't add the `__wf=reframed` parameter, so it fails to load behind a newer gateway. While host pages with an older `<web-fragment>` may still be running, pass the deprecated `stubAllIframes: true` option to `getWebMiddleware` or `getNodeMiddleware`: every iframe of a fragment, also a nested one, then gets the stub, as before. The option will be removed in 1.0.

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
