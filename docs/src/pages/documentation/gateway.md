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

- **The gateway's own headers are sent with both:** `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Fragment-Mode`, `Sec-Fetch-Dest` and the `additionalHeaders` of the middleware. This means that `additionalHeaders` go to every server that the function picks. If a `Request` already has one of these headers, its value is kept. If one is missing, the gateway copies it from the request that the function received, so delete it there to hold it back. Outside of Cloudflare Workers, the gateway also sets `Accept-Encoding`, because it decodes the response.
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

Answer with a `200` status, as above, to show only your html after a soft navigation. For any other status, `<web-fragment>` dispatches an `error` event and shows the status in front of the html.

`<web-fragment>` makes soft navigations with `fetch()`, so [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) usually blocks a redirect to a login page on another origin, and the fragment stays empty. If your `onEndpointFetchError` redirects a `401`, check for the `X-Fragment-Mode: embedded` request header, which only soft navigations send to it, and answer with html instead, for example a link to the login page.

| Request                                         | 4xx or 5xx response                                                                                   | The endpoint can't be reached                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Pierced page                                    | `onEndpointFetchError`, or the gateway's default error message                                        | `onEndpointFetchError`, or the default error message |
| Soft navigation                                 | `onEndpointFetchError`, or the response of the endpoint if the fragment has no `onEndpointFetchError` | `onEndpointFetchError`, or the default error message |
| Assets, and a fragment's own `fetch()` requests | the response of the endpoint                                                                          | `onEndpointFetchError`, or the default error message |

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

If an [endpoint function](#endpoint-functions) only decides where a request goes, return a string or a `Request` instead of calling `fetch()`. The gateway then sends the request itself, and takes care of compressed responses:

```js
endpoint: () => 'https://mycart.example.com';
```

A function that changes the response has to call `fetch()` and return a `Response`. `fetch()` decodes a compressed response, but keeps its `Content-Encoding` and `Content-Length` headers. Outside of Cloudflare Workers, the gateway drops those headers from a `gzip` or `deflate` response when the body is already decoded.

The gateway can't tell yet whether a `br` body is still encoded. If your function calls `fetch()` and the fragment's server answers with `br`, drop the headers yourself:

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
	decoded.headers.set('cache-control', 'no-store'); // your change to the response
	return decoded;
}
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
