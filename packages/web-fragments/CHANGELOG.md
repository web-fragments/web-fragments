# web-fragments

## 0.9.0

### Minor Changes

- [#412](https://github.com/web-fragments/web-fragments/pull/412) [`58b8795`](https://github.com/web-fragments/web-fragments/commit/58b8795716562e27f882a13478283124a6a6c6cc) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: report a page that contains the same bound fragment more than once

  A bound fragment (a `<web-fragment>` without `src`) shares the page's location, so it can be on a page only once. A page
  with two bound elements with the same `fragment-id` used to fail in ways that were hard to trace. On Cloudflare Workers
  the connection was reset partway through the page. Elsewhere the gateway pierced the fragment's html twice.

  Now only the first bound element shows the fragment, and the mistake is reported:

  - The gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) pierces the fragment into the first bound
    element, and logs an error that names the fragment and the page. In development mode it also shows the error inside
    each extra element. It logs the error once for each page, not on every request.
  - In the browser (`web-fragments`), each extra element fails to load: it logs an error and dispatches an `error` event.
    Like any element that failed to load, it doesn't load later on, even if the first element is removed:

    ```js
    const fragment = document.querySelector('#sidebar web-fragment');
    fragment.addEventListener('error', (event) => {
    	// Web Fragments: this page contains more than one bound <web-fragment fragment-id="com.example.cart">. …
    	console.log(event.message);
    });
    ```

  - An app can still replace an element with a new one with the same `fragment-id`, if it removes the old one in the same
    task. If the old one stays in the page for longer, for example while an exit animation runs, the new one fails. Tell
    us about your use case in [#443](https://github.com/web-fragments/web-fragments/issues/443).

  Unbound fragments aren't reported. A page can still contain any number of them with the same `fragment-id`, next to a
  bound one or without it. If the page has a bound element, the gateway now leaves the unbound ones alone, instead of
  piercing the html for the page's URL into them too:

  ```html
  <web-fragment fragment-id="com.example.product-card" src="/product-card?sku=1"></web-fragment>
  <web-fragment fragment-id="com.example.product-card" src="/product-card?sku=2"></web-fragment>
  ```

  The gateway also no longer pierces a fragment into a `<web-fragment>` inside a `<template>`, which isn't part of the page
  until the app clones it. A declarative shadow root (`<template shadowrootmode="open">`) is part of the page, so an element
  inside it is still pierced.

  **Migration:** this is a breaking change only for pages that keep two bound elements with the same `fragment-id` at the
  same time. Keep one of them and remove the others, or register the fragment a second time under another id, with the
  same config, and give the second element that id. Register it after the first one, so that the gateway still pierces
  the first one into the page:

  ```js
  // before
  gateway.registerFragment({ fragmentId: 'com.example.cart', ...cart });

  // after
  gateway.registerFragment({ fragmentId: 'com.example.cart', ...cart });
  gateway.registerFragment({ fragmentId: 'com.example.cart-sidebar', ...cart, piercing: false });
  ```

  ```html
  <!-- before -->
  <web-fragment fragment-id="com.example.cart"></web-fragment>
  <web-fragment fragment-id="com.example.cart"></web-fragment>

  <!-- after -->
  <web-fragment fragment-id="com.example.cart"></web-fragment>
  <web-fragment fragment-id="com.example.cart-sidebar"></web-fragment>
  ```

- [#463](https://github.com/web-fragments/web-fragments/pull/463) [`bc5556f`](https://github.com/web-fragments/web-fragments/commit/bc5556f9c8bda849ec70d277421325e64a26dfde) Thanks [@fazal-bhinder](https://github.com/fazal-bhinder)! - feat(gateway): warn when a fragment's `endpoint` is not an origin

  The gateway only uses the origin of a string `endpoint`, and silently ignored a path, query or hash in it.
  `registerFragment()` now logs a warning for an `endpoint` that isn't an `http:` or `https:` origin, or that is
  `undefined`, for example because an environment variable isn't set. This will be an error in 1.0.

  ```ts
  // before: logs a warning, `/apps/cart/` has never been used
  endpoint: 'https://shop.example.com/apps/cart/';

  // after: the gateway adds the path and query of each request
  endpoint: 'https://shop.example.com';
  ```

  To send requests to a different path, use an endpoint function.

- [#518](https://github.com/web-fragments/web-fragments/pull/518) [`419f219`](https://github.com/web-fragments/web-fragments/commit/419f219fb38aea7245ed6f2c12e01c4f855624d0) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): let `endpoint` functions return an origin or a `Request`

  An `endpoint` function can now decide where a request goes and leave the sending to the gateway. It can return a string, which is the origin to send the request to, or a `Request` to send. Functions that return a `Response` work as before.

  ```ts
  // before: call fetch(), and deal with redirects and compressed responses yourself
  endpoint: (request, init) => {
  	const { pathname, search } = new URL(request.url);
  	return fetch(new Request(new URL(pathname + search, lookUpAppOrigin(request)), request), init);
  },

  // after: return the origin, and the gateway adds the path and query
  endpoint: (request) => lookUpAppOrigin(request),
  ```

  Return a `Request` to change the path:

  ```ts
  endpoint: (request) => {
  	const { pathname, search } = new URL(request.url);
  	return new Request(new URL(`/apps/cart${pathname}${search}`, 'https://shop.example.com'), request);
  },
  ```

  In a Service Worker, a `Request` with a body, such as a `POST`, needs `body: await request.blob()`. The docs linked below have an example.

  A returned string sends the visitor's headers, including cookies, as a string `endpoint` does. A `Request` sends them only if you copy them, as above. Both send your `additionalHeaders`. To hold a header back, delete it before you return:

  ```ts
  endpoint: (request) => {
  	request.headers.delete('cookie');
  	return 'https://widgets.example.com';
  },
  ```

  A function that returns anything else, a string that isn't an `http:` or `https:` origin, or a `Request` with `redirect: 'error'`, now fails with an error that says what is expected. It reaches `onEndpointFetchError` like any other failed request. See [Endpoint functions](https://web-fragments.dev/documentation/gateway/#endpoint-functions).

- [#531](https://github.com/web-fragments/web-fragments/pull/531) [`0564d36`](https://github.com/web-fragments/web-fragments/commit/0564d36af432fc85f30842793647ec1ce2c97932) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa)! - feat(gateway): route everything under `/__wf/<fragmentId>/` to the fragment with that id

  `fetch()`, `XMLHttpRequest` and file requests under `/__wf/<fragmentId>/` now go to the fragment with that id, and on Cloudflare Workers WebSockets do too. You no longer need a route pattern for them, and the patterns of other fragments can't take them. If no fragment is registered with that id, the gateway answers with a `404` instead of passing the request to your app.

  A page or file in the directory that's opened by itself, for example with a link to `/__wf/com.example.cart/invoice.pdf`, now comes from the fragment unchanged, instead of being pierced into the app shell.

  **Breaking change:** route patterns no longer apply to these directories. If a fragment uses a directory whose name isn't its id, such as `/__wf/com.example.cart/` for the fragment `cart`, use the directory's name as the `fragmentId`, in the gateway's config and in `<web-fragment>`:

  ```diff
    gateway.registerFragment({
  - 	fragmentId: 'cart',
  - 	routePatterns: ['/__wf/com.example.cart/:_*', '/shop/:_*'],
  + 	fragmentId: 'com.example.cart',
  + 	routes: { navigations: ['/shop/:_*'] },
  ```

  ```diff
  - <web-fragment fragment-id="cart"></web-fragment>
  + <web-fragment fragment-id="com.example.cart"></web-fragment>
  ```

  `registerFragment()` warns about route patterns that name the directory of another id. It can't warn about a pattern like `/:_*`, but the `404` names the missing id.

  If your app or a second gateway behind this one serves files in a directory under `/__wf/`, they get a `404` too. Register the fragment in the first gateway, or move your app's files to another path.

  Files directly in `/__wf/`, and all other paths, work as before.

  Because an id is now also the name of a directory, `registerFragment()` checks its syntax: lowercase letters, digits, `-` and `.`, like in a domain name, with at most 63 characters in each part between dots and 253 in total.

  ```js
  gateway.registerFragment({ fragmentId: 'com.example.cart' /* ... */ }); // valid
  gateway.registerFragment({ fragmentId: 'shoppingCart' /* ... */ }); // warns, will be an error in 1.0
  gateway.registerFragment({ fragmentId: '_cart' /* ... */ }); // throws an error
  ```

  **Breaking change:** an id that doesn't start with a letter or digit is an error, because names such as `/__wf/_/` are reserved for Web Fragments. Rename the fragment in the gateway's config and in `<web-fragment>`.

  `registerFragment()` also warns about route patterns for the reserved urls: files directly in `/__wf/`, and everything under `/__wf/_/`.

  See https://web-fragments.dev/documentation/gateway#a-fragments-own-directory

- [#566](https://github.com/web-fragments/web-fragments/pull/566) [`79a9657`](https://github.com/web-fragments/web-fragments/commit/79a9657e3d7171cb2cd2ab5a3c4a75c40ba5bc8f) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): warn about fragment ids without a domain

  `registerFragment()` now logs a warning for an id without a dot, such as `cart`. Nothing else changes yet, but it will be an error in 1.0.

  Fragments from different teams share one page, and two of them can easily be called `cart`. Start the id with a domain that you own, in reverse order, and nobody else has the same one:

  ```diff
    gateway.registerFragment({
  - 	fragmentId: 'cart',
  + 	fragmentId: 'com.example.cart',
  ```

  ```diff
  - <web-fragment fragment-id="cart"></web-fragment>
  + <web-fragment fragment-id="com.example.cart"></web-fragment>
  ```

  In demos and tests, use `test.cart`.

  The warning about two fragments with the same id has a new text, and now says that this will be an error in 1.0 too. As before, the second fragment is ignored.

  See https://web-fragments.dev/documentation/naming-fragments for how to pick an id, and how to rename a fragment that several apps embed.

- [#360](https://github.com/web-fragments/web-fragments/pull/360) [`758165a`](https://github.com/web-fragments/web-fragments/commit/758165a293a7eff57271df5ac95d75cb9e918e01) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): serve a fragment's nested iframes from the fragment endpoint instead of a blank page

  Before, the gateway answered every iframe request that matched a fragment's `routePatterns` with the blank stub document of the reframed iframe, the hidden iframe in which `<web-fragment>` runs the fragment's scripts. So when a fragment embedded one of its own pages in an iframe (a nested iframe), it stayed blank:

  ```html
  <!-- in the cart fragment, served at /shop/cart -->
  <iframe src="/shop/cart/receipt-preview"></iframe>
  ```

  Now `<web-fragment>` from `web-fragments` marks the request of the reframed iframe with a `__wf=reframed` query parameter, and removes it from that iframe's location before any fragment script runs. `getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` serve the stub only to these requests and pass the requests of nested iframes on to the fragment endpoint.

  When a fragment reloads or hard navigates (`location.reload()`, `location.href = '/other'`), `<web-fragment>` keeps the marker on the reframed iframe's navigation, so the fragment's page no longer loads and runs its scripts there before the host page reloads or navigates. This uses the Navigation API, which every current browser supports.

  **Upgrading:** update the `web-fragments` package of your gateway and of your host app together. An older `<web-fragment>` doesn't mark its reframed iframe, so a newer gateway serves it the fragment's page, and the fragment fails to load with a "Fragment realm init error". If the gateway and the host app deploy separately, deploy the host app first: a newer `<web-fragment>` works with an older gateway.

  If host pages with an older `<web-fragment>` may keep running for a while, for example during a long rollout or while old pages stay cached, turn on the deprecated `stubAllIframes` middleware option. It brings back the old behavior: every iframe of a fragment, also a nested one, gets the stub. Turn it off once every host page runs the new `<web-fragment>`. The option will be removed in 1.0.

  ```js
  const middleware = getWebMiddleware(gateway, {
  	stubAllIframes: true, // deprecated, temporary: remove once no older <web-fragment> is running
  });
  ```

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`be8c127`](https://github.com/web-fragments/web-fragments/commit/be8c127ea72ba4961eb16e8ce18f97b1e6681ce0) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): keep a moved fragment alive, and load the fragment again when its `<web-fragment>` is inserted again

  A fragment was destroyed whenever its `<web-fragment>` left its place in the document, also when the app only moved the element: when a framework reordered a list, when a drag and drop library moved it, or when the app moved one of its ancestors. The element then still showed what the fragment had rendered, but nothing in it worked anymore, and it stayed like that when it was removed and inserted again.

  Now the fragment lives as long as the element is in the document:

  - **A move keeps the fragment**, with its state, its timers and its listeners, and a fragment that is still loading goes on loading. A move is anything that has the element back in the document when the code that took it out is done, without an `await` or a callback in between. An `<iframe>` loads again when it's moved; a fragment doesn't.
  - **An element that is inserted again loads its fragment again**, and dispatches `load` or `error` again, like an `<iframe>`. While it's not in the document, it's empty. That's also a way to retry a fragment that failed to load.

  ```js
  const fragment = document.querySelector('web-fragment');

  // a move: the fragment keeps running, and keeps its state
  sidebar.append(fragment);

  // not a move: the fragment is destroyed, and loads again a second later
  fragment.remove();
  setTimeout(() => sidebar.append(fragment), 1000);
  ```

  What to know when you upgrade:

  - An element that is moved into another document, such as the one of an `<iframe>`, is empty over there, and loads its fragment again when it's moved back. Its fragment was destroyed before too, but the element kept showing what the fragment had rendered.
  - A bound element that fails as a duplicate shows nothing. It could keep showing what its fragment had rendered before.
  - The hidden iframe of a removed fragment leaves the document in a microtask after `remove()` returns, and no longer before it returns.
  - `<web-fragment-host>`, which is internal, no longer has the `isPortaling` field and the `connectedMoveCallback()` method.
  - All `<web-fragment>` elements share one stylesheet for their own styles now. An element used to add a new one each time it was connected.

- [#553](https://github.com/web-fragments/web-fragments/pull/553) [`27b5871`](https://github.com/web-fragments/web-fragments/commit/27b5871c56ea398eefcb3695a2548ae601ad0e8d) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): rename iframeHeaders to fragmentRealmHeaders

  The headers in this fragment option of the gateway (`web-fragments/gateway`) apply to the fragment realm, the JavaScript realm that the fragment's scripts run in. For example, a `Content-Security-Policy` there applies to these scripts. The old name was easy to misread: a fragment can have iframes in its own content, such as a payment form, and the option never applied to those. That the realm comes from a hidden iframe is an implementation detail, so the new name doesn't mention it.

  To migrate, rename the option. Its values, and what it does, stay the same:

  ```diff
   gateway.registerFragment({
   	fragmentId: 'com.example.cart',
   	// ...
  -	iframeHeaders: { 'X-Frame-Options': 'SAMEORIGIN' },
  +	fragmentRealmHeaders: { 'X-Frame-Options': 'SAMEORIGIN' },
   });
  ```

  `iframeHeaders` is deprecated. It keeps working until 1.0, and the gateway logs a warning when a fragment is registered with it. If a fragment has both, only `fragmentRealmHeaders` is used.

- [#363](https://github.com/web-fragments/web-fragments/pull/363) [`3600cee`](https://github.com/web-fragments/web-fragments/commit/3600cee8e871eacfdcfb02687dc377a7786455c6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(elements): tag a fragment's same-origin `fetch()` and `XMLHttpRequest` calls with `X-Web-Fragment-Id`

  `<web-fragment>` now adds the `X-Web-Fragment-Id` header, set to its `fragment-id`, to the same-origin `fetch()` and `XMLHttpRequest` calls that the fragment's code makes, as it already did for the requests it makes for the fragment's html. When the route patterns of several fragments registered with `web-fragments/gateway` match one of these calls, the gateway now serves it from the fragment that made it, instead of from the first one registered.

  Cross-origin calls are left untouched, so they don't trigger a CORS preflight request. On a same-origin call, a value of `X-Web-Fragment-Id` that the fragment's code set itself is replaced with the fragment's id.

  ```js
  // inside the fragment "com.example.cart"
  await fetch('/api/cart'); // sent with X-Web-Fragment-Id: com.example.cart
  await fetch('https://api.stripe.com/v1/...'); // cross-origin: no header, no preflight
  ```

  A same-origin call that the server redirects to another origin, such as a file download from a storage service, makes the browser send a CORS preflight request to that origin because of the header. If that origin rejects it, `<web-fragment>` sends a `GET` or `HEAD` `fetch()` call again once without the header, so it keeps working as before. An `XMLHttpRequest` call, or a call with another method, that is redirected this way needs the other origin to allow the `X-Web-Fragment-Id` header in its CORS configuration.

  Fragment endpoints receive the extra request header. An endpoint on another origin that browsers fetch directly must allow it in its CORS configuration (`Access-Control-Allow-Headers`). `X-Web-Fragment-Id` is a routing hint, not authentication: any client can send it, so endpoints must not trust it to identify the caller.

- [#434](https://github.com/web-fragments/web-fragments/pull/434) [`0802508`](https://github.com/web-fragments/web-fragments/commit/0802508eaf59cae59adbe476772adac9de05dbf3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): stay out of compression negotiation, and keep rewritten html compressed on Node.js

  The gateway no longer decides which encodings a host and its fragments use, and compressed fragment responses now work on Node.js. One design replaces the fixes for compressed responses in [#318](https://github.com/web-fragments/web-fragments/issues/318), [#326](https://github.com/web-fragments/web-fragments/issues/326), [#328](https://github.com/web-fragments/web-fragments/issues/328), [#335](https://github.com/web-fragments/web-fragments/issues/335) and [#420](https://github.com/web-fragments/web-fragments/issues/420). Thank you @anfibiacreativa, @MikeFTV, @ofri-peretz and @nemanjamijonic: your fixes and their tests found the cases this design covers. 🙏

  - **Every runtime:** the gateway passes the client's `Accept-Encoding` on as is, and `web-fragments/gateway` no longer decodes responses. On Cloudflare Workers the runtime decodes, as before. On Netlify Edge Functions the gateway still drops the encoding headers of a response that `fetch()` decoded, and asks the app shell and `endpoint` functions for uncompressed html where it's going to rewrite it.
  - **Cloudflare Workers, html the gateway rewrites** (pierced pages, soft navigations) now streams when it arrives compressed. Before, it was held back until the end. It leaves the Worker without a `Content-Encoding`, and Cloudflare compresses it on its way to the client, unless it has `Cache-Control: no-transform`.
  - **Node.js, responses the gateway doesn't change** (assets, a fragment's `fetch()` requests, pages without a pierced fragment): they reach the client byte for byte, in any encoding, `br` and `zstd` included. Before, Node.js hosts could serve them with the `Content-Encoding` and `Content-Length` of a payload that `fetch()` had already decoded, so clients failed to read them or cut them short. The gateway now sends requests with `node:http` instead of `fetch()`, which can't be told not to decode. That includes the requests of `endpoint` functions that return an origin or a `Request`.
  - **Node.js, html the gateway rewrites** (pierced pages, soft navigations): the gateway asks only for encodings it can decode (`gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15+), decodes the html, rewrites it, and sends it in the encoding it arrived in, still streaming. Before, html that a function `endpoint` returned still compressed was pierced as garbage. Rewritten responses get `Vary: Accept-Encoding`.

  Rewritten html that arrives uncompressed still leaves uncompressed. If compression in front of the gateway should do all the compressing, turn the gateway's part off with the new `recompressHtml` option of `getNodeMiddleware()`:

  ```js
  import { getNodeMiddleware } from 'web-fragments/gateway/node';

  app.use(compression());
  app.use(getNodeMiddleware(gateway, { recompressHtml: false }));
  ```

  Other changes you may notice on Node.js:

  - An app shell that answers a page the gateway pierces in an encoding it wasn't asked for and that can't be decoded now gets a `502 Bad Gateway` and a logged error, instead of a page without its fragment. A fragment endpoint that does so is handled as a failed endpoint (`onEndpointFetchError`).
  - An `endpoint` function that only decides where a request goes keeps compression intact if it returns an origin or a `Request`, instead of calling `fetch()`, which decodes the response:

    ```js
    // before: assets and data reach the client uncompressed
    endpoint: (request, init) => {
    	const { pathname, search } = new URL(request.url);
    	return fetch(new Request(new URL(pathname + search, lookUpAppOrigin(request)), request), init);
    },

    // after: they reach the client as the fragment's server compressed them
    endpoint: (request) => lookUpAppOrigin(request),
    ```

  - The gateway sets the `Accept-Encoding` of a `Request` that a function returns, to what the client accepts. A value that the function sets has no effect.
  - A function `endpoint` that returns the response of `fetch()` gets the stale `Content-Encoding` and `Content-Length` headers of the payload `fetch()` decoded dropped. A function that builds a new response from a decoded `br` response has to drop them itself, see [Compression](https://web-fragments.dev/documentation/gateway/#compression).
  - Settings that apply to `fetch()` only, such as undici's `setGlobalDispatcher()` or a mocked `fetch()`, no longer apply to requests that the gateway sends. `NODE_USE_ENV_PROXY=1` and `NODE_EXTRA_CA_CERTS` work as before. If you need such a setting, call `fetch()` in an `endpoint` function:

    ```js
    // before
    setGlobalDispatcher(new Agent({ connect: { ca: myCompanyCa } }));
    gateway.registerFragment({ fragmentId: 'com.example.cart', endpoint: 'https://cart.internal' /* ... */ });

    // after
    gateway.registerFragment({
    	fragmentId: 'com.example.cart',
    	endpoint: (request, init) => {
    		const { pathname, search } = new URL(request.url);
    		return fetch(new Request(new URL(pathname + search, 'https://cart.internal'), request), init);
    	},
    	// ...
    });
    ```

  - Fragment endpoints no longer get the headers that `fetch()` adds by itself: `accept: */*`, `accept-language: *`, `sec-fetch-mode: cors` and `user-agent: node`.
  - A client that sends no `Accept-Encoding` gets rewritten html uncompressed.
  - When a client disconnects, the gateway aborts its request to the fragment endpoint, also while it waits for the app shell or for a fragment that has gone quiet.
  - A fragment that can't be fetched is logged with its id, the request and the reason.
  - The headers of a response are sent right away, not with the first byte of its body. An `EventSource` opens before its first event.
  - An app shell's repeated `Set-Cookie` headers stay separate on pierced pages.

  In development mode on Cloudflare Workers, the gateway no longer sets `Content-Encoding: identity` on compressed fragment assets and data responses. That worked around Wrangler and the Cloudflare Vite plugin holding back compressed responses ([workers-sdk#6577](https://github.com/cloudflare/workers-sdk/issues/6577), [#8004](https://github.com/cloudflare/workers-sdk/issues/8004)), which is fixed in wrangler 4.176.2, miniflare 5.20261217.1 and @cloudflare/vite-plugin 2.2.2. Upgrade to them to keep streamed fragment responses streaming in `wrangler dev`; with older versions they still work, but arrive only once they end.

  Also in development mode, the gateway no longer rewrites `Accept-Encoding: zstd` to `gzip, br` on fragment requests. That workaround for [workers-sdk#9522](https://github.com/cloudflare/workers-sdk/issues/9522) isn't needed anymore: current Wrangler and the Cloudflare Vite plugin already set every incoming request's `Accept-Encoding` to `br, gzip`, as Cloudflare does in production.

  On a Node.js server, use `getNodeMiddleware()`. `getWebMiddleware()` still works on Node.js, for platforms such as Vercel Routing Middleware, but `fetch()` decodes every compressed response there, so everything leaves it uncompressed. On Bun it no longer drops stale headers either, and Bun isn't supported. To move a Node.js server:

  ```js
  // before
  import { getWebMiddleware } from 'web-fragments/gateway';
  // after, on a Node.js server
  import { getNodeMiddleware } from 'web-fragments/gateway/node';

  app.use(getNodeMiddleware(gateway));
  ```

  See [Compression](https://web-fragments.dev/documentation/gateway/#compression).

- [#366](https://github.com/web-fragments/web-fragments/pull/366) [`3441a2c`](https://github.com/web-fragments/web-fragments/commit/3441a2c588d28432184460cc88327ea816fcb20c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - refactor(gateway): match route patterns with the native `URLPattern` API instead of path-to-regexp

  `web-fragments/gateway` now matches route patterns with [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API), the web platform's built-in URL matcher, whose syntax is based on path-to-regexp 6. Common patterns, such as `/cart`, `/cart/:_*`, `/products/:id` and `(.*)`, match the same request paths as before: still case-insensitively and with or without a trailing slash. A `*` wildcard (`/api/*`), which path-to-regexp 6 rejected, now works too.

  The gateway no longer bundles a URL matcher: Node.js 24+, Cloudflare Workers, Deno and Bun use their built-in `URLPattern`.

  **Breaking: some less common patterns require special care.** They have to be written slightly differently now. `registerFragment()` throws an error for them that names the fragment and the pattern, and says what to change.

  Most of them need it to keep your gateway fast and available: a crafted request path could make them so slow to match that it slows down or stalls the gateway, which is a denial-of-service (DoS) attack, like [CVE-2024-45296](https://github.com/advisories/GHSA-9wv6-86v2-598j) in path-to-regexp. The others aren't about performance: `URLPattern` either throws an error for them, or would match more paths than before.

  | Requires special care                                                            | Example                                            | Write it as                                                                          |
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

  For example, if you have several parameters in a path segment:

  ```diff
  - routePatterns: ['/flights/:from-:to'],
  + routes: { navigations: ['/flights/:from([^\\/\\-]+)-:to'] },
  ```

  The backslashes in the table are doubled, like in a JavaScript string. See [Route patterns](https://web-fragments.dev/documentation/gateway#route-patterns) for details.

  In custom regular expressions for search params, the value is now percent-encoded. For example, to allow spaces in `/search?q=:term([\\w ]*)`, change it to `/search?q=:term([\\w%]*)`.

  **Node.js 22:** Node.js 22 has no `URLPattern`, so there the gateway loads [`urlpattern-polyfill`](https://www.npmjs.com/package/urlpattern-polyfill), a new optional peer dependency. If your gateway runs on Node.js 22, install it; no code changes are needed:

  ```diff
    "dependencies": {
  +   "urlpattern-polyfill": "^10.1.0",
      "web-fragments": "..."
    }
  ```

  ```sh
  npm install urlpattern-polyfill
  ```

  Without it, the gateway middleware logs an error that says to install it when it's created, and requests fail with the same error (in Express and Connect, it's passed to the error handler). If you call `FragmentGateway#matchRequestToFragment()` directly instead of using the middleware, `import 'urlpattern-polyfill';` before matching. You can remove the polyfill once you're on Node.js 24 or newer.

- [#235](https://github.com/web-fragments/web-fragments/pull/235) [`70b4847`](https://github.com/web-fragments/web-fragments/commit/70b48479377b7af6a83342171647dba311ada8ec) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): add the `exportNamedIframes` fragment option, which makes scripts such as Stripe.js work inside a fragment

  Browsers leave iframes in a shadow root out of `window.frames`, so a nested iframe (one that a fragment inserted) couldn't find itself in `window.parent.frames`. Stripe.js checks exactly that in each of its iframes (`window.parent.frames[window.name] === window.self`), so a Stripe payment form inside a fragment never rendered (`IntegrationError: ... Element didn't mount normally.`).

  A fragment opts in with its gateway config:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.checkout',
  	// ...
  	exportNamedIframes: true, // the checkout uses Stripe.js
  });
  ```

  The named nested iframes (those with a `name` attribute) of such a fragment then live in the light DOM of `<web-fragment>`, and a `<slot>` renders each one where the fragment inserted it, so they are frames of the page. The fragment can still look them up by name, and messages it sends that way come from the iframe's parent:

  ```js
  // in the fragment
  window.frames['payment-frame'].postMessage({ type: 'init' }, 'https://payments.example');
  // in the iframe, event.source === window.parent
  ```

  The code for this is loaded only for fragments that opt in. The fragment's stylesheets no longer match its named iframes, their `parentNode` is `<web-fragment>`, and in pierced html they load twice; see https://web-fragments.dev/documentation/reframing#iframes-inside-a-fragment for all side effects.

  Fragments that don't set the option are unchanged, except that the first named cross-origin iframe such a fragment loads logs a console warning that points to the option. Set `exportNamedIframes: false` to silence it.

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`49cbe99`](https://github.com/web-fragments/web-fragments/commit/49cbe993089b7553b384d9895c2d46522f7e74e0) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): add the `nestedIframeLoadTimeout` option

  The `load` event of a fragment waits up to 10 seconds for each nested iframe (an `<iframe>` in the fragment's own html) that is still loading. Set `nestedIframeLoadTimeout`, in milliseconds, to wait shorter or longer, or to `Infinity` to wait without a limit:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.reports',
  	// ...
  	nestedIframeLoadTimeout: 30_000, // the embedded reports are slow to load
  });
  ```

- [#325](https://github.com/web-fragments/web-fragments/pull/325) [`e1451d8`](https://github.com/web-fragments/web-fragments/commit/e1451d816a709469ae1e033f2648e8a244ce8555) Thanks [@IgorMinar](https://github.com/IgorMinar)! - Node.js 22 is now the minimum supported version for `web-fragments/gateway` and `web-fragments/gateway/node`

  Node.js 20 reached end of life on 2026-04-30 and is no longer tested or supported. The gateway is now tested on Node.js 22, the oldest Node.js LTS line still supported upstream, and on Node.js 26, the newest stable release. Nothing in the package changed, and it doesn't declare an `engines` field, so installs on Node.js 20 still work, but problems specific to Node.js 20 won't be fixed. If your gateway runs on Node.js 20, upgrade to Node.js 22 or newer.

- [#510](https://github.com/web-fragments/web-fragments/pull/510) [`25abf8c`](https://github.com/web-fragments/web-fragments/commit/25abf8cb9743280709feb6099f04c582f3117630) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): rename onSsrFetchError to onEndpointFetchError

  The gateway (`web-fragments/gateway`) calls this handler when a request to the fragment's `endpoint` fails, and not only during SSR: also when the endpoint can't be reached for an asset, data or soft navigation request. The new name says so, and matches the `endpoint` option.

  To migrate, rename the option. The handler's parameters, its return value and when it's called stay the same:

  ```diff
   gateway.registerFragment({
   	fragmentId: 'com.example.cart',
   	// ...
  -	onSsrFetchError: () => ({ response: new Response('<p>The cart is unavailable.</p>') }),
  +	onEndpointFetchError: () => ({ response: new Response('<p>The cart is unavailable.</p>') }),
   });
  ```

  `onSsrFetchError` is deprecated. It keeps working until 1.0, and the gateway logs a warning when a fragment is registered with it. If a fragment has both, `onEndpointFetchError` is used.

- [#369](https://github.com/web-fragments/web-fragments/pull/369) [`9aeff30`](https://github.com/web-fragments/web-fragments/commit/9aeff30e0cd1fc8d5646f8cdb25d2608794d89d3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): send POST navigations to the app shell and pierce fragments with a GET

  A hard navigation with a request body, such as a `<form method="post">` submitted without JavaScript, to a route of a piercing fragment didn't work reliably: the fragment endpoint took the body, so `getWebMiddleware()` failed with `TypeError: Body is unusable`, and the app shell behind `getNodeMiddleware()` could get an empty body.

  Now the gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) sends such a navigation to the app shell with its body, and pierces the fragment with a `GET` of the same URL. The app shell owns the document, so it handles the submission, like a multi-page app or CMS expects. This is how `<iframe>` behaves too: after a form `POST` to a page, the page's server gets the `POST`, and each `<iframe>` in the page loads its document with a `GET`.

  ```html
  <!-- in the app shell's page, where the fragment registered for '/blog/:_*' is pierced -->
  <form method="post" action="/blog/hello">…</form>
  ```

  `getNodeMiddleware()` also no longer starts reading the request body before anyone asks for it, so an app shell behind it gets the whole body of these navigations, also when it reads the body late (for example after a session lookup) and also on routes of fragments registered with `piercing: false`.

  **Breaking change, in theory:** one obscure setup behaves differently. With `getNodeMiddleware()`, if the app shell answered a `POST` to a pierced route without reading its body, the fragment endpoint used to get the `POST` with its body. Now it gets a `GET`, and the app shell gets the body. We know of no app that depends on this, so we don't expect it to affect anyone. If your fragment handles a form `POST` this way, handle the `POST` in the app shell, or submit the form with `fetch()` from the fragment, which still sends the `POST` and its body to the fragment endpoint:

  ```js
  // before: <form method="post" action="/shop/cart"> submitted as a navigation
  // after: the same form, submitted from the fragment's JavaScript
  form.addEventListener('submit', async (event) => {
  	event.preventDefault();
  	await fetch(form.action, { method: 'POST', body: new FormData(form) });
  });
  ```

  Redirects from the app shell (POST-redirect-GET) pass through to the browser as before. Requests that a fragment makes with `fetch()` or `XMLHttpRequest` still go to the fragment endpoint with their body, so fragments should submit their own forms with `fetch()`.

  Fragment forms that are submitted before the fragment's JavaScript has loaded go to the app shell too. If your app needs them to reach the fragment, please tell us about your use case in [#368](https://github.com/web-fragments/web-fragments/issues/368): a POST-redirect-GET to the fragment is one way we could support them.

- [#537](https://github.com/web-fragments/web-fragments/pull/537) [`4ebf333`](https://github.com/web-fragments/web-fragments/commit/4ebf333bd7528228954b66f393ae59c58d497b10) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): run the middleware in production mode by default

  `getWebMiddleware()` from `web-fragments/gateway` and `getNodeMiddleware()` from `web-fragments/gateway/node` now default to
  `mode: 'production'`. Previously they defaulted to `'development'`, so an app that didn't pass `mode` showed its visitors the
  fragment's endpoint, the body of its error response or a stack trace when a fragment failed to load. Now they see a generic message.

  **Breaking change:** if your app doesn't pass `mode`, opt in to development mode where you develop it, to keep seeing these
  details on the page. For example, with Vite:

  ```diff
  -const middleware = getWebMiddleware(gateway);
  +const middleware = getWebMiddleware(gateway, { mode: import.meta.env.DEV ? 'development' : 'production' });
  ```

  Or on Node.js, with `NODE_ENV=development` set on your machine:

  ```diff
  -app.use(getNodeMiddleware(gateway));
  +app.use(getNodeMiddleware(gateway, { mode: process.env.NODE_ENV === 'development' ? 'development' : 'production' }));
  ```

  Nothing changes for apps that already pass `mode`.

- [#399](https://github.com/web-fragments/web-fragments/pull/399) [`081375a`](https://github.com/web-fragments/web-fragments/commit/081375a1860575688ea3cc7293add41e058786b1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): drop the `X-Web-Fragment` and `X-Web-Fragment-*` headers of fragment responses

  These response headers are reserved for the gateway, which uses them to tell the browser about a fragment. `web-fragments/gateway` and `web-fragments/gateway/node` now drop them from the responses of fragment endpoints and of `onSsrFetchError`, also when they are listed in `forwardFragmentHeaders`, so only the gateway can set them.

  **Breaking change:** if a fragment sends a header of its own with such a name, the browser no longer gets it. Rename the header:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	// ...
  	forwardFragmentHeaders: ['x-cart-version'], // before: 'x-web-fragment-version'
  });
  ```

- [#567](https://github.com/web-fragments/web-fragments/pull/567) [`60c367f`](https://github.com/web-fragments/web-fragments/commit/60c367f0e485398630cab93ce3917d5f91e2b5f5) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): route requests by their type with `routes`, and deprecate `routePatterns`

  A fragment's own `fetch()` and `XMLHttpRequest` calls now reach the fragment whatever their path, as they would on the fragment's own server. Two fragments on one page can both call `/api/items`, and each reaches its own server. A fragment's files and apis are in its own directory, `/__wf/<fragmentId>/`, so only the pages that show it need a pattern, in the new `routes` option of `registerFragment()` in `web-fragments/gateway`:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.shop',
  	endpoint: 'https://shop.example.com',
  	// its files and apis are in /__wf/com.example.shop/, which needs no pattern
  	routes: { navigations: ['/shop/:_*'] },
  });
  ```

  - There's no list for data requests: `<web-fragment>` tags a fragment's `fetch()` and `XMLHttpRequest` calls with the `X-Web-Fragment-Id` header, so the gateway knows which fragment made them without a pattern. Give WebSockets, `EventSource` and `sendBeacon()`, which can't carry a header, urls in the fragment's directory.
  - `navigations` patterns match page loads, iframes, and `<web-fragment>` loading the fragment's html. `assets` patterns match everything else: scripts, styles, images, and calls that aren't tagged with a fragment's id, such as a `fetch()` in a Web Worker.
  - Files that can't move into the fragment's directory yet can keep their path in `assets`, for example `assets: ['/shop-static/:_*']`.
  - `registerFragment()` throws for an `assets` pattern that matches every path, such as `/:_*` (it goes only in `navigations`), and for a config with both `routes` and `routePatterns`.
  - Every path of a fragment's server that uses `routes` can now be reached through the gateway, because any client can send the `X-Web-Fragment-Id` header. That's the same as deploying the fragment on its own.
  - A pattern in `routes` under another fragment's directory, or under a url that's reserved for Web Fragments, such as `/__wf/_/`, throws too. In `routePatterns`, it still only warns.
  - The app shell's answers to `fetch()` and `XMLHttpRequest` calls get `Vary: X-Web-Fragment-Id`, added to the app's own `Vary`, because a fragment's call to the same url gets a different answer. Before, a browser could serve a fragment the app shell's cached response.
  - A `fetch()` call or soft navigation whose `X-Web-Fragment-Id` names a fragment that isn't registered gets a `404`, so the `<web-fragment>` fires an `error` event. Register every `fragment-id` that a page uses: to show a fragment twice, reuse its `fragment-id` for an unbound copy, or register the second id too. While any fragment of the gateway uses `routePatterns`, such requests are routed by their path instead, as before, with a warning, so that nothing breaks when you upgrade.
  - A fragment's call into another fragment's directory, `/__wf/<other-id>/`, still reaches that fragment, with a warning: fragments should not send requests to each other. It will be a `400` in 1.0. Two registrations with the same `endpoint` are one app, and aren't affected.
  - `FragmentGateway#matchRequestToFragment()` takes the type of the request as an optional third parameter.
  - A request without a `Sec-Fetch-Dest` header, which browsers don't send to a plain `http:` origin and Safari before 16.4 never sends, now counts as a page load if it's a `GET` or `HEAD` that accepts `text/html`. Before, it counted as an asset, so such a page load got the fragment's raw html instead of the pierced page.

  `routePatterns` is deprecated and will be removed in 1.0. It routes as before, and `registerFragment()` logs a warning that links to the migration guide. To migrate, put pages in `navigations`, move the fragment's files into its own directory under an id that starts with your domain, and drop the patterns of files and of api paths that only the fragment calls:

  ```ts
  // before
  gateway.registerFragment({
  	fragmentId: 'cart',
  	routePatterns: ['/shop/:_*', '/_fragment/cart/:_*', '/api/cart/:_*'],
  	endpoint,
  });
  // after: its files and apis are in /__wf/com.example.cart/
  gateway.registerFragment({ fragmentId: 'com.example.cart', routes: { navigations: ['/shop/:_*'] }, endpoint });
  ```

  Files that can't move yet can keep their old path in `assets` for a while, for example `assets: ['/_fragment/cart/:_*']`. [Rename a fragment](https://web-fragments.dev/documentation/naming-fragments/#rename-a-fragment) has the steps for changing the id while the files move, also when several apps embed the fragment.

  With `routes`, a fragment's calls to urls of the app shell reach the fragment instead. If a fragment relies on such calls, get that data through the fragment's own server. See [Migrating from `routePatterns`](https://web-fragments.dev/documentation/gateway/#migrating-from-routepatterns).

- [#512](https://github.com/web-fragments/web-fragments/pull/512) [`1c0c6e5`](https://github.com/web-fragments/web-fragments/commit/1c0c6e583cfdebe68cc3fa733e799597313a68b3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): show the same error for a failed fragment on pierced pages and soft navigations

  When a fragment endpoint answers with a 4xx or 5xx status, or can't be reached, the user now sees the same html whether the
  fragment is pierced or fetched by `<web-fragment>`: the response of `onEndpointFetchError`, or the gateway's default error message.

  - `web-fragments/gateway`: without an `onEndpointFetchError`, a soft navigation now gets the default error message, with the
    endpoint's status. Previously it got the endpoint's own error page, with all of its headers. To keep both, pass the
    response on:

    ```ts
    gateway.registerFragment({
    	fragmentId: 'com.example.cart',
    	// ...
    	onEndpointFetchError: (request, responseOrError) => ({
    		response:
    			responseOrError instanceof Response
    				? responseOrError
    				: new Response('<p>The cart is unavailable.</p>', { headers: { 'content-type': 'text/html' } }),
    	}),
    });
    ```

  - `web-fragments/gateway`: the default error message keeps the headers of the endpoint's response that are listed in
    `forwardFragmentHeaders`, on pierced pages too. Other headers no longer reach the browser on a failed soft navigation, so
    list the ones you need, for example if the endpoint ends a session with a `Set-Cookie` when it answers with a `401`:

    ```ts
    gateway.registerFragment({
    	fragmentId: 'com.example.cart',
    	// ...
    	forwardFragmentHeaders: ['set-cookie'],
    });
    ```

  - `web-fragments/gateway`: the default error message is friendlier to end users in `production` mode, and doesn't reveal
    internals. In `development` mode it now names the fragment too, and shows the headers and body of the endpoint's
    response in collapsed code blocks instead of rendering the body.
  - `web-fragments`: `<web-fragment>` shows the html of an error response as is, without `error fetching … (HTTP Status = …)` in
    front of it. It still dispatches an `error` event for it.

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`35c7edd`](https://github.com/web-fragments/web-fragments/commit/35c7edda759e243696aef6527c6cb7b9cb938e5c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(elements): let the browser schedule the scripts of a fragment

  The scripts of a fragment now run when and in the order in which they'd run if the fragment was a page of its own. The browser decides that itself, in the fragment's hidden iframe, instead of our JavaScript. We test more than 800 ways to run a script in Chromium, Firefox and WebKit. 74% of them now behave exactly like without Web Fragments in every browser, up from about 40%. [The full list](https://github.com/web-fragments/web-fragments/blob/main/packages/web-fragments/src/elements/reframed/SCRIPT-EXECUTION-COVERAGE.md) also has the ones that don't.

  What works now:

  - **`document.write()`**, `document.writeln()`, `document.open()` and `document.close()`, for example in tags of ads and analytics:

    ```html
    <script>
    	document.write('<script src="/legacy-widget.js"><\/script>');
    </script>
    <script>
    	widget.init(); // runs after legacy-widget.js
    </script>
    ```

  - **Handler attributes and `javascript:` links** run in the fragment instead of the host page:

    ```html
    <button onclick="addToCart(this.dataset.id)" data-id="42">Add to cart</button>
    ```

    Two kinds still run in the host page: attributes that a script sets on an element that isn't in the document yet, and `onload` or `onerror` attributes in the HTML of a pierced fragment if the event fires before the library starts.

  - **Content Security Policies** in `fragmentRealmHeaders` with nonces, hashes and `'strict-dynamic'`, `integrity` attributes, and Trusted Types.
  - **`load` events** that wait for the fragment's scripts, stylesheets, images and same-origin iframes, and scripts that wait for the stylesheets before them.
  - `document.currentScript` in every script, `document.scripts`, `document.images` and `document.forms`, `window.event`, import maps after the first module, SVG scripts, and scripts in declarative shadow roots.
  - Scripts that come from `Range` methods, templates, or another document run in the fragment instead of the host page.
  - **An app shell can start Web Fragments before the page has arrived.** The scripts of a pierced fragment run as they arrive, and its `DOMContentLoaded` and `load` events wait for the rest of its HTML. Before, scripts that arrived after the start never ran, and a fragment that arrived after it was requested twice, or ran twice:

    ```html
    <!-- in the app shell -->
    <script type="module" async>
    	import { initializeWebFragments } from 'web-fragments';
    	initializeWebFragments();
    </script>
    ```

  - **Events of the fragment's own window:** a fragment gets the `message` events of what it posts to itself and of the answers to its messages, the `error` and `unhandledrejection` events of its own code, and `storage` events for what other documents store, such as the app shell:

    ```js
    // in a fragment
    window.addEventListener('unhandledrejection', (event) => report(event.reason));
    window.addEventListener('storage', (event) => {
    	if (event.key === 'theme') applyTheme(event.newValue);
    });
    ```

  - A listener that a fragment adds to its `window` or `document` with `{ once: true }` runs once. It could run twice: for an event in the fragment, and for one in the app shell.

  `writable-dom` isn't a part of the package anymore.

  **Upgrading:** most apps have nothing to do. Check these:

  - The `load` event of `<web-fragment>`, and of the fragment's window, now also waits for the fragment's `async` scripts. To hide a placeholder earlier, listen for something that the fragment itself signals.
  - If the Content Security Policy in a fragment's `fragmentRealmHeaders` has a `trusted-types` directive, add the policy of the library to it:

    ```diff
    -"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app"
    +"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app web-fragments"
    ```

  - A fragment's `error` and `unhandledrejection` listeners, `window.onerror` and `window.onunhandledrejection` now get the errors of the fragment's own code, like those of a page in an iframe. They no longer get the errors of the app shell's code. To report those too, listen in the app shell.
  - The app shell's `error` listeners and `window.onerror` no longer get what a fragment's listeners of `window` and `document` throw, such as a `keydown` or `resize` listener. Like every other error of the fragment's code, it now goes to the fragment's own `error` listeners.
  - A fragment's `storage` listeners no longer get an event for what the fragment itself stores, like those of every page. They now get one for what the app shell or another fragment stores.
  - Update the gateway together with the elements. The gateway now ends the HTML of a pierced fragment with an empty `<wf-end hidden>` element, which the library removes, and renames the `async` attribute of inline scripts to `data-script-async` until they run. With an older gateway, a pierced fragment that is still arriving is complete only once the whole page is. The gateway also adds a `data-wf-pierced` attribute with the fragment's id to the `<style>` that it puts at the start of the page's `<head>`, so that a `<web-fragment>` waits for a pierced fragment that is still on its way.
  - While a pierced fragment loads, each script that didn't run yet is a hidden `<wf-script>` element in its DOM, so that scripts don't find the scripts after them.

- [#292](https://github.com/web-fragments/web-fragments/pull/292) [`969fb45`](https://github.com/web-fragments/web-fragments/commit/969fb45e1770843803def366720dc7eb9885b0eb) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa)! - feat(gateway): run the fragment gateway in a Service Worker

  `getWebMiddleware()` from `web-fragments/gateway` now also works in a Service Worker, so an application whose hosting can't run server-side middleware, such as a static host, can pierce fragments into its pages. Edge or server middleware remains the preferred production setup. Call the middleware from the Service Worker's `fetch` event handler:

  ```js
  import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

  const middleware = getWebMiddleware(gateway);
  self.addEventListener('fetch', (event) =>
  	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest))),
  );
  ```

  It differs from a server-side gateway: the first visit isn't pierced, search engines don't see fragments, and a cross-origin fragment endpoint must allow CORS requests. See https://web-fragments.dev/documentation/deployment to choose where to run the gateway, and https://web-fragments.dev/documentation/service-worker to set up a Service Worker gateway.

- [#411](https://github.com/web-fragments/web-fragments/pull/411) [`39f96c0`](https://github.com/web-fragments/web-fragments/commit/39f96c02a2fc0e8e82d1b8952a47f9c5841c1b9b) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): stream pierced fragments on every runtime

  Outside Cloudflare Workers, the gateway read the whole fragment response before it sent the first byte of a pierced
  page. This applied to `web-fragments/gateway/node` with Express or Connect, and to `getWebMiddleware` on runtimes such as
  Deno or a Service Worker. Now the app shell is sent as soon as the fragment's response headers arrive, and the fragment's
  html follows chunk by chunk as the fragment sends it, as it already did on Cloudflare Workers. The gateway uses one code
  path on every runtime: the `HTMLRewriter` that is built into Cloudflare Workers and Bun, and an up-to-date WebAssembly
  build of the same rewriter elsewhere.

  The gateway reads the fragment's response only as fast as the client reads the page, and it cancels the fragment's
  response when the client goes away, when the app shell fails while it streams, and when the app shell has no place for
  the fragment.

  `getNodeMiddleware` (`web-fragments/gateway/node`) treats the app's own response the same way:

  - A slow client slows the app down. `response.write()` returns `false` once the gateway's buffer is full, and `'drain'`
    is emitted when there is room again, as for any Node.js response. Before, the gateway buffered everything that the
    app wrote.
  - A client that goes away no longer makes `response.write()` throw in an app that writes some more.
  - An app that destroys its response midway, as `stream.pipeline()` does when the response body fails, gets its response
    aborted. Before, the client waited forever.

  One thing behaves differently: a fragment response that fails partway through its body no longer turns the page into a
  500 error, because the page has already started. The gateway aborts the response instead, as a server does when it
  fails while streaming: the browser keeps the part of the page that arrived. It doesn't send the rest of the app shell,
  because the fragment may have stopped inside a tag or a `<style>` or `<script>` element, which would swallow the
  markup that follows. The gateway logs the failure with `console.error`, with the fragment's id, and
  `onSsrFetchError` isn't called for it.

  The gateway also works in a bundled Node.js server, such as the server of an Angular app, with no extra
  configuration. The WebAssembly build of the rewriter is now part of its JavaScript on Node.js and Deno, so there is
  no `html_rewriter_bg.wasm` file for the server to find at runtime. It adds about 470 KB to such a server bundle, and
  about 4 ms to the first pierced request of a process.

  **Upgrading:** if your app lists `htmlrewriter` as an external dependency so that the gateway works in a bundled Node.js
  server, remove it. For example, in an Angular app, in `angular.json`:

  ```diff
  -"externalDependencies": ["htmlrewriter"]
  ```

  and in `package.json`, if it's there:

  ```diff
  -"htmlrewriter": "npm:wf-htmlrewriter@0.0.13"
  ```

- [#113](https://github.com/web-fragments/web-fragments/pull/113) [`993f26b`](https://github.com/web-fragments/web-fragments/commit/993f26b9f3e08b2f0b4a6136ea3bbf6fe5518b1a) Thanks [@m0tts](https://github.com/m0tts)! - feat(elements): dispatch `load` and `error` events on `<web-fragment>`

  Like `<img>` and `<iframe>`, `<web-fragment>` now dispatches a `load` event once its fragment has loaded, or an `error` event (an `ErrorEvent` whose `error` property holds the reason) if the fragment's HTML couldn't be fetched or the fragment couldn't be initialized. Use them to show loading indicators and fallbacks, or to report fragment failures to your error monitoring. See [Load and error events](https://web-fragments.dev/documentation/elements#load-and-error-events).

### Patch Changes

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`bd3d0fc`](https://github.com/web-fragments/web-fragments/commit/bd3d0fc344a40386207b30a8dde5917a5613414e) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): stop loading a fragment when its `<web-fragment>` is removed

  When a `<web-fragment>` was removed from the document while its fragment was still loading, the request for the fragment's HTML went on until the server had answered it. Chrome and Safari open at most six connections to a server over HTTP/1.1, so an app shell that replaces fragments faster than their server answers, for example while the user clicks through its navigation, had to wait with its own requests. The removed element could also still dispatch an `error` event, if the response had failed, and images further down in the HTML could still be requested.

  Now the request is aborted when the element is removed, like the request of an `<iframe>` that is removed: the fragment's server sees the connection close, and the network panel of the browser shows the request as cancelled. A removed element dispatches neither `load` nor `error`:

  ```js
  const fragment = document.createElement('web-fragment');
  fragment.setAttribute('fragment-id', 'com.example.recommendations');
  fragment.addEventListener('error', showFallback);
  slot.append(fragment);

  // The user navigates on before the fragment has loaded.
  // This aborts the request, and showFallback() isn't called anymore.
  fragment.remove();
  ```

- [#523](https://github.com/web-fragments/web-fragments/pull/523) [`08757e8`](https://github.com/web-fragments/web-fragments/commit/08757e8f6e5d703fe12b866269195392b981f108) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): send `Vary: Sec-Fetch-Dest` with the assets of a fragment

  `getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` now add `Vary: Sec-Fetch-Dest` to responses for a fragment's assets, such as images, scripts and styles, as they already did for pages, data requests and soft navigations. A navigation to the same URL gets the app shell, so the browser's HTTP cache has to keep the two apart.

  ```http
  GET /__wf/com.example.products/logo.svg
  Sec-Fetch-Dest: image

  HTTP/1.1 200 OK
  Cache-Control: public, max-age=3600
  Vary: Sec-Fetch-Dest
  ```

  A `Vary` header that the fragment endpoint sends is kept. A cache that honors `Vary` may store an asset once for each way it's loaded, for example with `<img>` and with `fetch()`.

- [#295](https://github.com/web-fragments/web-fragments/pull/295) [`ae0a8f5`](https://github.com/web-fragments/web-fragments/commit/ae0a8f5391fd92a6072f11e8c38cb4d73256ed2e) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa)! - fix(reframed): make patched history properties configurable and writable

  The `history` property on bound fragment windows and the `pushState`, `back`, `forward` and `length` overrides on unbound fragment windows were defined without `configurable` and `writable`, which made them permanently locked. Frameworks, extensions or tooling that wrap or re-define these properties inside a fragment no longer throw.

- [#459](https://github.com/web-fragments/web-fragments/pull/459) [`194cc7e`](https://github.com/web-fragments/web-fragments/commit/194cc7e2ff2c867ec34b3bce765705cbe0022e87) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): recognize a fragment's `<html>`, `<head>` and `<body>` when their prototype was changed

  Inside a fragment, these elements are rendered as `<wf-html>`, `<wf-head>` and `<wf-body>`, and act like the originals.
  If code had changed the prototype of such an element before it was inserted, the element was skipped, so its `tagName`
  was `WF-BODY` instead of `BODY`, for example. It's now recognized whatever its prototype is:

  ```js
  const body = document.body.cloneNode();
  Object.setPrototypeOf(body, Object.create(Object.getPrototypeOf(body)));
  document.documentElement.append(body);
  body.tagName; // 'BODY', was 'WF-BODY'
  ```

- [#458](https://github.com/web-fragments/web-fragments/pull/458) [`31fb8ed`](https://github.com/web-fragments/web-fragments/commit/31fb8edd952e31bc0cea3a13218ad8e940a10617) Thanks [@IgorMinar](https://github.com/IgorMinar)! - perf(elements): use less memory and CPU time to start a fragment

  `instanceof` checks in a fragment also recognize objects of the app shell's realm, for example
  `event instanceof MouseEvent`. Setting that up made the browser create every Web API constructor for each fragment. Now
  about a quarter of them, such as `HTMLDivElement` and `MouseEvent`, are only created when the fragment uses them.
  `instanceof` works as before.

  In Chrome, this saves about 0.4 MB of memory and 3 to 5 ms of CPU time per fragment.

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`cdf6986`](https://github.com/web-fragments/web-fragments/commit/cdf69868860ddea26b8a45c91ddf918b93d96dfb) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): return the fragment's document from `getRootNode({ composed: true })` inside of a shadow root

  In a fragment, `getRootNode({ composed: true })` of an element in a shadow root, such as that of a web component, returned the document of the app shell, and not the fragment's `document`:

  ```js
  // in a fragment
  const shadowRoot = document.querySelector('#host').attachShadow({ mode: 'open' });
  const button = shadowRoot.appendChild(document.createElement('button'));

  button.getRootNode({ composed: true }) === document; // was false, is true now
  ```

- [#494](https://github.com/web-fragments/web-fragments/pull/494) [`8b469f7`](https://github.com/web-fragments/web-fragments/commit/8b469f70a1718fe77cb16633e3d4e197e6077dd6) Thanks [@dodoshell](https://github.com/dodoshell)! - fix(elements): support the `is` option of `document.createElement()` and `document.createElementNS()`

  Inside a fragment, these methods ignored the fragment's definition of a customized built-in element and returned a plain element. They now use it, in browsers that support customized built-in elements (Safari doesn't):

  ```js
  // inside a fragment
  customElements.define('my-button', class MyButton extends HTMLButtonElement {}, { extends: 'button' });
  document.createElement('button', { is: 'my-button' }); // now a MyButton, was a plain button
  ```

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`e0a3ce1`](https://github.com/web-fragments/web-fragments/commit/e0a3ce135dfe776a5da33c0a687db98ae4f56e03) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): never run the scripts of a destroyed fragment in the app shell's context

  A `<web-fragment>` that was removed from the document, or moved within it, kept the DOM of its fragment, while the fragment itself was destroyed. A script that was inserted into that DOM afterwards ran in the app shell's JavaScript context, with the app shell's `window` and `document`, because the fragment's own context was gone. That happened when the app shell kept the element and inserted it again, when the app shell removed the fragment's hidden iframe itself, and in Safari, which still calls the event listeners of a destroyed fragment:

  ```js
  // inside a fragment: a listener that loads more code on demand
  button.addEventListener('click', () => {
  	const script = document.createElement('script');
  	script.src = '/assets/details.js';
  	document.head.append(script);
  });
  ```

  Such a script doesn't run anymore, and neither does the code of an `onclick` or another event handler attribute of an element that is inserted there. The nodes of a destroyed fragment also keep the fragment's document as their `ownerDocument`, instead of getting the app shell's.

  Moving the element no longer destroys its fragment, so the scripts of a moved fragment run in the fragment's own context, as before the move.

- [#493](https://github.com/web-fragments/web-fragments/pull/493) [`9806a66`](https://github.com/web-fragments/web-fragments/commit/9806a661b6c3e8943702f71361cec07154246eee) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): leave the default styles of Web Fragments out of `document.styleSheets` in fragments

  `document.styleSheets` of a fragment started with a style sheet that isn't the fragment's own. Code that changes the first style sheet changed that one instead of its own:

  ```js
  document.styleSheets[0].insertRule('h1 { color: green }'); // now changes the fragment's first style sheet
  ```

  If your fragment skips the first style sheet to work around this, for example with `document.styleSheets[1]`, please remove that.

- [#500](https://github.com/web-fragments/web-fragments/pull/500) [`11a9599`](https://github.com/web-fragments/web-fragments/commit/11a959940cba7b8423ae2e38e4adfaa9be0b8239) Thanks [@akysil](https://github.com/akysil)! - fix(elements): run a script that a fragment inserts empty once its text or `src` is set

  A script that a fragment inserted empty ran only when its text was added through an insertion method such as `append()` or `appendChild()`. When the text or the `src` was set afterwards, the script never ran, and there was no error. It now runs once, in the fragment, as soon as it gets its text or `src`, as on a plain page:

  ```js
  const script = document.createElement('script');
  document.body.append(script);
  script.textContent = 'console.log("hi")'; // logs "hi"
  ```

  This covers `text`, `textContent`, `innerText`, `innerHTML`, the `src` property and `setAttribute('src', …)`.

- [#502](https://github.com/web-fragments/web-fragments/pull/502) [`409a4c5`](https://github.com/web-fragments/web-fragments/commit/409a4c521ff89a5fbe53c00ab9a49f24e67188f2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): don't print the source code of a function `endpoint` in the development error page

  In `development` mode, the default error for a fragment that can't be fetched shows the fragment's `endpoint`. When the endpoint is a function, it now shows `Endpoint: a fetch function` instead of the function's source code. Gateways that run in a Service Worker also no longer cause an unhandled promise rejection when the response to a redirected fragment request can't be cancelled.

- [#502](https://github.com/web-fragments/web-fragments/pull/502) [`ea0a08d`](https://github.com/web-fragments/web-fragments/commit/ea0a08d3eec0239796842f39f7f0ddd4c33745a2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): dispatch `error` when a fetched fragment fails to start

  If a fragment's HTML was fetched but the fragment couldn't be set up, for example because the code for `exportNamedIframes` failed to load after a new deploy of the app shell, `<web-fragment>` dispatched neither `load` nor `error`, and the failure surfaced only as an unhandled promise rejection. It now dispatches `error`, so the app can show a fallback:

  ```js
  fragment.addEventListener('error', (event) => {
  	showFallback(event.error);
  });
  ```

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`2aa2516`](https://github.com/web-fragments/web-fragments/commit/2aa251682e2d2e8d7b201cd5b0a0edff5e5b44f1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): compute styles and run constructed animations in fragments in Firefox

  In Firefox, `getComputedStyle()` returned an empty style for every element of a fragment, and `document.timeline` stood still, so an animation that the fragment's code constructed never started. Firefox doesn't render the hidden iframe that runs the fragment's scripts, and both need a rendered document. Code that measures elements or reads CSS custom properties got empty strings, and code that waited for such an animation waited forever.

  ```js
  // in a fragment
  getComputedStyle(document.body).getPropertyValue('--brand-color'); // was '' in Firefox

  const fade = new Animation(new KeyframeEffect(dialog, { opacity: [0, 1] }, 200));
  fade.play();
  await fade.finished; // never resolved in Firefox
  ```

  `getComputedStyle()` of a fragment is now answered by the window that renders the fragment's elements, in every browser. In Firefox, `document.timeline` of a fragment is now a timeline that advances, and `new Animation(effect)` uses it. So is a timeline that the fragment makes with `new DocumentTimeline()`. Like in an iframe, their time counts from when the fragment's realm was created, the same as `performance.now()` and the timestamps of `requestAnimationFrame()` in the fragment. Chromium and WebKit already did all of this, and nothing changes there.

- [#333](https://github.com/web-fragments/web-fragments/pull/333) [`38833fa`](https://github.com/web-fragments/web-fragments/commit/38833fac06d6d0189074a0319745fe31fc81d0bc) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): don't run a pierced fragment's scripts again in the host page when it's portaled in Firefox 144+

  When a pierced `<web-fragment-host>` was moved into its `<web-fragment>`, browsers that support `moveBefore()` used it without first making the fragment's scripts inert. Firefox 144 and newer then ran those scripts a second time, in the host page's window instead of the fragment's, which typically failed because the host page's `document` can't see the fragment's DOM. The scripts are now kept inert while the fragment is moved, as they already were in browsers without `moveBefore()`.

- [#387](https://github.com/web-fragments/web-fragments/pull/387) [`4e12390`](https://github.com/web-fragments/web-fragments/commit/4e12390217203fb94409df58089c45277550481c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): forward the fragment's own headers with `forwardFragmentHeaders`

  `forwardFragmentHeaders` copied the listed headers from the page itself, so a pierced page got a second copy of the app shell's values instead of the fragment's. Now `web-fragments/gateway` and `web-fragments/gateway/node`:

  - copy the listed headers from the fragment response that is pierced into the page, or from the `onSsrFetchError` response when that is pierced instead;
  - don't add a listed header that this response doesn't have (before, an empty header was added);
  - forward each of the fragment's `Set-Cookie` headers separately, instead of one header with the cookies joined by commas.

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	// ...
  	// the page now gets the cart fragment's cookies and Server-Timing, next to the app shell's
  	forwardFragmentHeaders: ['set-cookie', 'server-timing'],
  });
  ```

- [#388](https://github.com/web-fragments/web-fragments/pull/388) [`66c4a2d`](https://github.com/web-fragments/web-fragments/commit/66c4a2de3e47b30fff41af16eabfacac04cc358c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run a fragment's module and `defer` scripts before its `DOMContentLoaded` event

  A fragment's `DOMContentLoaded` event fired as soon as its html was in place, before its module scripts and `defer` scripts had run. A fragment that registers a `DOMContentLoaded` listener in a module script missed the event whenever that script loaded slowly, so the listener never ran. For example, this click handler was never registered:

  ```html
  <button id="party">Party!</button>
  <script type="module">
  	document.addEventListener('DOMContentLoaded', () => {
  		document.querySelector('#party').addEventListener('click', celebrate);
  	});
  </script>
  ```

  Fragments now load like documents do. Once the fragment's html has been parsed, `document.readyState` becomes `'interactive'`, its module scripts (inline and external) and `defer` scripts run one at a time in document order, and only then does `DOMContentLoaded` fire. This applies to both pierced and fetched fragments. Scripts that a fragment's code inserts, and `async` scripts, still run as soon as they are loaded, and `DOMContentLoaded` doesn't wait for them.

- [#249](https://github.com/web-fragments/web-fragments/pull/249) [`1ae6bea`](https://github.com/web-fragments/web-fragments/commit/1ae6bea476a1aefe6e8f38e5a7ee57f3edb0e217) Thanks [@m0tts](https://github.com/m0tts)! - fix(elements): follow redirects returned by the fragment endpoint when a fragment is fetched in the browser

  Since the gateway passes fragment redirects through to the browser, `<web-fragment>` received the redirect target's content but kept the original URL, so the fragment's `location` didn't match what its server rendered. A `<web-fragment>` that fetches its content in the browser (an unbound fragment, or a bound fragment that wasn't pierced, for example after a client-side navigation or with `piercing: false`) now behaves like an iframe or the browser following a redirect:

  - If the redirect target is still served by the same fragment, the fragment's `location` is replaced with the redirect target, without a new history entry. For a bound fragment this updates the host's `location` too, and dispatches `popstate` on the host window, just like the fragment calling `history.replaceState()`. The `src` attribute of an unbound fragment keeps its original value, like an iframe's `src` attribute.
  - If the redirect target is served by the app shell, another fragment, or another origin, a bound fragment navigates the host to it with `location.replace()`, and an unbound fragment shows an error, since it can't navigate the host.

  Pierced fragments are unchanged: the gateway still renders a fragment fetch error when the fragment endpoint redirects a request it is piercing.

  Additionally, `history.replaceState()` in an unbound fragment now updates the fragment's own history stack, so `history.back()` and `history.forward()` no longer restore the location from before the `replaceState()` call.

- [#421](https://github.com/web-fragments/web-fragments/pull/421) [`f13bad9`](https://github.com/web-fragments/web-fragments/commit/f13bad91c9d35dbf3db3190711533f32fc93aa28) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): report a fragment response that fails midway with the `error` event

  When the response to a fragment's fetch failed after it had started, for example because the connection was lost, or because Firefox cancelled it when the page navigated away, the `<web-fragment>` element dispatched `load` and no `error`, as if the truncated fragment had loaded successfully. The failure itself surfaced only as an unhandled promise rejection in the host page (`TypeError: network error` in Chrome, `TypeError: Error in input stream` in Firefox, `TypeError: Load failed` in Safari).

  The element now dispatches `error` instead of `load` in this case, like it does when the fetch fails before the response arrives, and nothing is left unhandled. The original error is the `cause`:

  ```js
  fragment.addEventListener('error', (event) => {
  	console.log(event.error.message); // "Failed to stream fragment from /recommendations"
  	console.log(event.error.cause); // TypeError: network error
  });
  ```

  What was streamed before the failure stays in the fragment. If your app hides a fragment when its `error` event fires, for example to show a fallback, it now also hides a truncated fragment that it used to show.

- [#415](https://github.com/web-fragments/web-fragments/pull/415) [`31e1803`](https://github.com/web-fragments/web-fragments/commit/31e1803f16e16ae0359786391232e84b90f2df02) Thanks [@IgorMinar](https://github.com/IgorMinar)! - docs: rewrite the README, and add an npm description and keywords

  The README on npm now has a quick start, explains how Web Fragments works and what it does and doesn't isolate, compares it with iframes and Module Federation, and lists the supported environments and known limitations. It also shows how one registration can serve any number of apps, including ones generated after the gateway was deployed:

  ```js
  gateway.registerFragment({
  	fragmentId: 'com.example.generated-apps',
  	piercing: false,
  	routes: { navigations: ['/_generated/:appId/:_*'], assets: ['/_generated/:appId/:_*'] },
  	endpoint: async (request) => {
  		const appId = new URL(request.url).pathname.split('/')[2];
  		return new Response(await loadGeneratedApp(appId), { headers: { 'content-type': 'text/html' } });
  	},
  });
  ```

- [#332](https://github.com/web-fragments/web-fragments/pull/332) [`de517a8`](https://github.com/web-fragments/web-fragments/commit/de517a83d0ee5e84000d14fa4b39da317945897c) Thanks [@ofri-peretz](https://github.com/ofri-peretz)! - `getNodeMiddleware` no longer terminates the Node.js process when a fragment response body errors midway

  When the fragment server dropped the connection halfway through a response, or a fetcher returned a body stream that failed, the error surfaced as an unhandled `'error'` event and the whole gateway process exited. The failing request's response is now aborted and the gateway keeps serving other requests, and the error is logged with `console.error`.

  When a client disconnects before a fragment response has been fully sent, the gateway now also cancels the fragment response body, so the fragment endpoint is no longer read to the end for nobody.

- [#433](https://github.com/web-fragments/web-fragments/pull/433) [`ad99942`](https://github.com/web-fragments/web-fragments/commit/ad9994288a5f2229b9dd8af2a504a55026760eb1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): pass the body of responses to a fragment's own `fetch()` requests through unchanged

  `getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` rewrote `<html>`, `<head>` and `<body>` into `<wf-html>`, `<wf-head>` and `<wf-body>` in every response to a fragment's `fetch()`, `XMLHttpRequest` or `EventSource` request, whatever its `Content-Type`. JSON or Server-Sent Events that contained such tags came back changed. The body of these responses now comes back as the fragment endpoint sent it, html included:

  ```js
  // in the fragment: the endpoint answers {"html":"<html><body>x</body></html>"}
  const { html } = await (await fetch('/__wf/com.example.products/api/data')).json();
  // before: '<wf-html><wf-body>x</wf-body></wf-html>', now: '<html><body>x</body></html>'
  ```

  Only the soft navigations of `<web-fragment>`, which send `X-Fragment-Mode: embedded`, are still rewritten.

  The headers of these responses are handled like those of a fragment's assets, with these changes:

  - Data and soft navigation responses carry `Vary: Sec-Fetch-Dest, X-Fragment-Mode, X-Web-Fragment-Id` (before: `Vary: Sec-Fetch-Dest`), so that the browser's HTTP cache doesn't serve a data response to a soft navigation of the same URL, or the reverse, or a response of one fragment to a request that names another fragment of the same route in its `X-Web-Fragment-Id` header.
  - A fetcher (function) `endpoint` gets the client's `Accept-Encoding`, instead of `gzip, deflate` only, and a response it returns still encoded is passed through encoded, with its `Content-Encoding`.

- [#291](https://github.com/web-fragments/web-fragments/pull/291) [`2afcb71`](https://github.com/web-fragments/web-fragments/commit/2afcb71c2329b26d8b0fc2b49e8553719b5e3557) Thanks [@kaledkowski](https://github.com/kaledkowski)! - fix(gateway): handle failed fragment fetches and request bodies in the Node.js gateway

  - `web-fragments/gateway/node`: forwarding a request with a body (POST, PUT, PATCH, DELETE) to a fragment no longer fails with `TypeError: RequestInit: duplex option is required when sending a body`, which left the request hanging and crashed the process with an unhandled rejection.
  - `web-fragments/gateway`: when the fragment endpoint can't be reached for an asset, data or soft navigation request, the gateway now calls the fragment's `onSsrFetchError` handler and serves its response (or the default error response), instead of rejecting. Previously only pierced (document) requests used `onSsrFetchError`. Use the request's `sec-fetch-dest` header to tell document requests from others.

- [#519](https://github.com/web-fragments/web-fragments/pull/519) [`d5d3584`](https://github.com/web-fragments/web-fragments/commit/d5d3584b176be3ee8805848d54235bbc146c3d6c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): keep the server running when a request can't be turned into a web `Request`

  `getNodeMiddleware()` from `web-fragments/gateway/node` now passes the error to the app's error handler when a request to a fragment's route can't be represented as a web `Request`, for example because of its method. Before, the error terminated the Node.js process in Express 4 and Connect apps. No change is needed in your app.

- [#351](https://github.com/web-fragments/web-fragments/pull/351) [`8114f8b`](https://github.com/web-fragments/web-fragments/commit/8114f8bd532faa63c74c9178982ac4a3a55fa0cc) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): match fragment routes with search params in the Node.js middleware, and warn about ambiguous fragment ids

  - `getNodeMiddleware` from `web-fragments/gateway/node` now matches route patterns with search params (for example `/page?tab=:tab`) and honors the `X-Web-Fragment-Id` header, the same way `getWebMiddleware` from `web-fragments/gateway` already did. Before, such requests were always passed on to the app shell.
  - When the route patterns of several fragments match a request, and its `X-Web-Fragment-Id` header names none of them, the gateway now logs a one-time warning. The request is still served by the first fragment registered, as before, but it may be the wrong one: make the route patterns of these fragments not overlap.

- [#383](https://github.com/web-fragments/web-fragments/pull/383) [`5eaeae9`](https://github.com/web-fragments/web-fragments/commit/5eaeae914c293775ecc9bbd462f7c93f08367bb8) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): don't crash when a pierced fragment fails while the app shell response is passed through

  On a hard navigation to a pierced route, the gateway starts fetching the fragment while it waits for the app shell. When the app shell response is an error, a redirect or not HTML, the gateway serves it as is, without the fragment. If the fragment fetch then failed, its rejection was left unhandled, which can terminate the Node.js process. The gateway now discards that fragment response (and cancels its body, so the connection to the fragment endpoint is released), in both `web-fragments/gateway` and `web-fragments/gateway/node`. The same applies when the app shell `next()` itself throws.

  Thanks to Natalia Venditto (@anfibiacreativa) for finding this.

- [#437](https://github.com/web-fragments/web-fragments/pull/437) [`56569b6`](https://github.com/web-fragments/web-fragments/commit/56569b65f498f35d40b222a95cebc5448c553c6a) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): let the app shell wrap `history` methods while bound fragments are on the page

  Code in the app shell that wraps `history.pushState`, `replaceState`, `back`, `forward` or `go` by assigning to them now works the same as on a page without Web Fragments. Before, once the first bound fragment initialized, such an assignment was silently ignored, so routers like Qwik Router (QwikCity), analytics and session replay tools never saw navigations if they set up their wrapper after Web Fragments did. The bound fragments still learn about every navigation, as long as the wrapper calls the function it replaced:

  ```js
  const pushState = history.pushState;
  history.pushState = (state, title, url) => {
  	trackPageView(url);
  	return pushState.call(history, state, title, url);
  };
  ```

  Code in a bound fragment can patch its `history` methods the same way, by assigning to them or with `Object.defineProperty()`. Before, the fragment's patch was ignored, or with `Object.defineProperty()` it replaced the app shell's method. Now the fragment's own code calls its patch, just like on a page of its own, and the app shell and other fragments keep their own methods.

- [#438](https://github.com/web-fragments/web-fragments/pull/438) [`8831a8d`](https://github.com/web-fragments/web-fragments/commit/8831a8d6190bc728e912f779f72572c13c6a6d2e) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): follow app shell navigations with the Navigation API instead of patching `history`

  Bound fragments now learn about navigations in the app shell from the Navigation API's [`currententrychange`](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/currententrychange_event) event. In browsers that support it (Chrome and Edge 102, Firefox 147, Safari 26.2), Web Fragments no longer changes the app shell's `history` object. Older browsers are still supported: there, Web Fragments wraps only `history.pushState()` and `replaceState()`.

  This also fixes the `popstate` events that bound fragments get:

  - When the app shell calls `history.back()`, `forward()` or `go()`, bound fragments get one `popstate` event, after the location changed. Before, they got an extra one first, while `location` still had the old URL.
  - Bound fragments now follow navigations that the app shell intercepts with the Navigation API:

    ```js
    // in the app shell
    navigation.addEventListener('navigate', (event) => {
    	event.intercept({ handler: () => renderRoute(event.destination.url) });
    });

    // bound fragments now get a popstate event for this
    navigation.navigate('/products/42');
    ```

- [#350](https://github.com/web-fragments/web-fragments/pull/350) [`45222ea`](https://github.com/web-fragments/web-fragments/commit/45222ea900d46f1d238b0431228a8a2d6a569875) Thanks [@Jefftopia](https://github.com/Jefftopia)! - fix(elements): make `initializeWebFragments()` safe to call more than once

  Calling `initializeWebFragments()` a second time threw because the custom elements were already defined. Later calls now skip elements that are already registered. If either element name is already defined by something else, such as another copy of web-fragments, `initializeWebFragments()` registers neither element and logs a warning instead of throwing.

  ```ts
  import { initializeWebFragments } from 'web-fragments';

  initializeWebFragments();
  initializeWebFragments(); // used to throw, now does nothing
  ```

- [#423](https://github.com/web-fragments/web-fragments/pull/423) [`a5b67c3`](https://github.com/web-fragments/web-fragments/commit/a5b67c39eda3b3d88fb7d64706e772353155afdb) Thanks [@nemanjamijonic](https://github.com/nemanjamijonic)! - fix(elements): let `<web-fragment>` wait for a `fragment-id` that is set after the element is inserted

  `<web-fragment>` read its `fragment-id` only when it was inserted into the document, and threw "The <web-fragment> is missing fragment-id attribute!" if it wasn't set yet. Frameworks insert an element before they set its bound attributes, so a dynamic fragment id, such as Angular's `[attr.fragment-id]`, didn't work. Like an `<iframe>`'s `src`, `fragment-id` can now be set after insertion, and the element waits for it:

  ```js
  const fragment = document.createElement('web-fragment');
  slot.append(fragment);
  fragment.setAttribute('fragment-id', 'com.example.recommendations'); // loads the fragment now
  ```

  If you set `fragment-id` after inserting the element, set `src` in the same task. If the element already has its `fragment-id` when you insert it, set `src` before inserting it. Once the element is in the document with a `fragment-id`, changing its `fragment-id` is ignored with a console warning, as before but no longer silently: insert a new `<web-fragment>` to show another fragment.

- [#316](https://github.com/web-fragments/web-fragments/pull/316) [`e2c95d7`](https://github.com/web-fragments/web-fragments/commit/e2c95d7687e06ba419a5ba7ba03b9630f4e48ec6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run scripts inserted via a DocumentFragment in the fragment

  A fragment script that inserted a `DocumentFragment` containing `<script>` elements had those scripts run in the host page's window instead of the fragment's. They now run in the fragment, like scripts inserted any other way.

- [#327](https://github.com/web-fragments/web-fragments/pull/327) [`8bcfc08`](https://github.com/web-fragments/web-fragments/commit/8bcfc08e476b9887fe7a69efd531d5d71c881de9) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa)! - fix(elements): let layered app styles override the default `display` of fragment elements

  The default `display: block` styles for `<web-fragment>`, `<web-fragment-host>` and the elements that stand in for a fragment's `<html>` and `<body>` were unlayered. Unlayered rules beat every cascade layer regardless of specificity, so they overrode app styles that live in a layer, such as a utility class from a CSS framework that uses `@layer` (Tailwind CSS and most modern ones do) on the fragment's `<body>` or on `<web-fragment>`. This affected fragments rendered by `<web-fragment>` and fragments pierced into the host page by `web-fragments/gateway`.

  The defaults now live in a `web-fragments-defaults` cascade layer that is declared first, so every app layer wins over them. Unlayered app styles behave as before. The fragment's head stays hidden: its `display: none` is still unlayered, so no layered app style can reveal it.

  Layered app rules that match these elements now apply where they were ignored before. For example, a layered reset such as `* { all: unset; }` now also resets their `display`. If that changes your layout, scope the rule so it doesn't match these elements, or set their `display` explicitly.

- [#502](https://github.com/web-fragments/web-fragments/pull/502) [`3b0b158`](https://github.com/web-fragments/web-fragments/commit/3b0b1583261944ee13309b9956dc89b12197d5af) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): call `handleEvent()` of listener objects like the browser does

  When a fragment added an object with a `handleEvent()` method as a listener on its `window`, `document`, `<html>` or `<body>`, `this` in `handleEvent()` was the event target instead of the object. Two objects of the same class also counted as the same listener, so only the first one was called. Both now work as in a standalone page:

  ```js
  class ShortcutListener {
  	constructor(key, action) {
  		this.key = key;
  		this.action = action;
  	}
  	handleEvent(event) {
  		if (event.key === this.key) this.action();
  	}
  }

  window.addEventListener('keydown', new ShortcutListener('s', save));
  window.addEventListener('keydown', new ShortcutListener('p', print));
  ```

- [#537](https://github.com/web-fragments/web-fragments/pull/537) [`198de7c`](https://github.com/web-fragments/web-fragments/commit/198de7cb229d888dcdd60f669fc3c866ed265779) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): log the status of a fragment's error response that the app doesn't handle

  When a fragment endpoint answers with an error and the gateway shows its default error message, `web-fragments/gateway` and
  `web-fragments/gateway/node` now log the reason, so that you can find it in production too, where the page doesn't show it:

  ```
  WF Gateway: fragment "cart" answered GET /cart with HTTP 500
  ```

  Nothing is logged for a response that the fragment's `onEndpointFetchError` handles.

- [#349](https://github.com/web-fragments/web-fragments/pull/349) [`30ebc1d`](https://github.com/web-fragments/web-fragments/commit/30ebc1d0a0d81f63a52da3bc7ab0cbe11c308d36) Thanks [@Jefftopia](https://github.com/Jefftopia)! - fix(elements): run scripts passed to `append()`, `prepend()`, `replaceChildren()`, `replaceWith()`, `before()` and `after()` in the fragment

  When fragment code passed more than one node to one of these methods, every script except the last one ran in the host page's window instead of the fragment's. `before()` and `after()` ran all their scripts in the host page, and so did `before()`, `after()` and `replaceWith()` on text and comment nodes. Scripts now run exactly once, in argument order, in the fragment:

  ```js
  // in a fragment: both scripts now run in the fragment's window, first `setup`, then `widget`
  container.append(setup, widget);
  ```

  Two more fixes:

  - `replaceChildren()` called without arguments empties the element again. Inside a fragment it used to do nothing.
  - Passing strings to these methods, such as `container.append('Hello ', name)`, no longer logs a warning that they aren't supported.

- [#491](https://github.com/web-fragments/web-fragments/pull/491) [`92679d0`](https://github.com/web-fragments/web-fragments/commit/92679d0bd06ee5accc26a4916ddc3b9bc02c42dd) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): make `document.getElementsByName()`, `getElementsByTagName()` and `getElementById()` behave like the native functions in fragments

  - `getElementsByName()` returned the first element or `null`, and now returns a list. This kept apps with the App Router of Next.js from starting as a fragment (thanks to @yaabed for the report!):

    ```js
    document.getElementsByName('next-route-announcer')[0]; // threw a TypeError if there was no such element
    ```

  - `getElementsByTagName()` returned a fixed `NodeList`, and now returns a live `HTMLCollection`. If your fragment calls `forEach()` on the result, which an `HTMLCollection` doesn't have, use `[...document.getElementsByTagName('li')].forEach()` instead. Do that also if your fragment adds `forEach()` to `HTMLCollection.prototype` itself, because that doesn't reach this list.
  - `getElementById()` threw an error for ids that contain quotes.

- [#410](https://github.com/web-fragments/web-fragments/pull/410) [`7f7b0d0`](https://github.com/web-fragments/web-fragments/commit/7f7b0d04b075823213ad01750e96bc20a20477b5) Thanks [@akysil](https://github.com/akysil)! - docs(gateway): add a tested Netlify Edge Functions sample

  `getWebMiddleware()` from `web-fragments/gateway` is now tested on Netlify Edge Functions. See the Netlify section in Getting started and `samples/netlify` for a working setup.

- [#434](https://github.com/web-fragments/web-fragments/pull/434) [`d273916`](https://github.com/web-fragments/web-fragments/commit/d273916918b08c1a5718e2227d9a4dfe923aa6f0) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): keep `getNodeMiddleware()` working next to compression middleware

  Compression middleware for Node.js servers (`compression`, `@polka/compression`, which Vite's preview server uses) patches the response it is given, and keeps the response's event listeners to itself until the first write. Next to `getNodeMiddleware()` from `web-fragments/gateway/node` that broke two things:

  - Mounted behind the gateway, it took over the listeners of the response the gateway sends, so the connection was closed before the response was complete.
  - Mounted in front of the gateway, it held back the `drain` events an app shell waits for, so a large app shell response that the gateway had to read before writing anything, such as one it pierces a fragment into, could stall for good.

  Both orders work now:

  ```js
  app.use(compression());
  app.use(getNodeMiddleware(gateway));
  ```

- [#383](https://github.com/web-fragments/web-fragments/pull/383) [`fa5861e`](https://github.com/web-fragments/web-fragments/commit/fa5861efca782c87f4962f6413a5d13926b3ae62) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): don't crash the Node.js gateway when a client disconnects before its response is ready

  With `getNodeMiddleware()` from `web-fragments/gateway/node` on Node.js 24 or newer, a client that disconnected while the gateway was still waiting for a fragment or the app shell crashed the process with `ERR_STREAM_UNABLE_TO_PIPE`. The gateway now drops the response for a client that is gone.

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`1bddc61`](https://github.com/web-fragments/web-fragments/commit/1bddc61e20da1d36c5e50f1b8d961e5f11299d46) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): deliver the events of `when()` on the window and the document of a fragment

  `window.when()` and `document.when()`, which Chromium has, return an [Observable](https://wicg.github.io/observable/#event-target-integration) of events. In a fragment it never got an event of the fragment's elements, such as a click, while `addEventListener()` did.

  ```js
  // in a fragment
  document
  	.when('click')
  	.filter((event) => event.target.matches('button[data-action]'))
  	.subscribe((event) => run(event.target.dataset.action)); // never ran
  ```

  Now it gets the same events as a listener that `addEventListener()` adds. `when()` of an element always worked.

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`e0a3ce1`](https://github.com/web-fragments/web-fragments/commit/e0a3ce135dfe776a5da33c0a687db98ae4f56e03) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): destroy a pierced fragment when its `<web-fragment>` leaves before the fragment is ready

  A pierced fragment is moved into its `<web-fragment>` element once the fragment is ready. If the app shell had removed the element by then, for example because the user had navigated on, the move failed with an unhandled `HierarchyRequestError` in Chrome and Firefox, and in all browsers the fragment kept running without anything that could remove it.

  Now the fragment is destroyed when the element is removed, like a fragment that is in its element already, and the removed element dispatches no `load` event. If the element is inserted again later, it fetches the fragment:

  ```js
  const fragment = document.createElement('web-fragment');
  fragment.setAttribute('fragment-id', 'com.example.cart');
  document.body.append(fragment);
  // the pierced fragment isn't ready yet
  fragment.remove();
  // nothing of the fragment runs anymore

  // later: the element fetches the fragment, and dispatches `load`
  document.body.append(fragment);
  ```

  An app can still replace the element with a new one before the fragment is ready, in the same task: the new element gets the pierced fragment.

- [#562](https://github.com/web-fragments/web-fragments/pull/562) [`6c8cbd0`](https://github.com/web-fragments/web-fragments/commit/6c8cbd0d248c04d871d8a46d761448563b430134) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements, gateway): load the nested iframes of a pierced fragment after the scripts above them

  In a pierced fragment, a nested iframe (an `<iframe>` in the fragment's own html) could load before the fragment's scripts ran. The scripts then missed the messages that it sent while it was loading:

  ```html
  <script>
  	window.addEventListener('message', (event) => {
  		if (event.data === 'ready') showPaymentForm(); // sometimes never called
  	});
  </script>
  <iframe src="https://payments.example.com/form"></iframe>
  ```

  Like in a document, a nested iframe now loads once the scripts above it have run, except for scripts with `async`, `defer` or `type="module"`, which it doesn't wait for. This applies to `src` and `srcdoc`. Nested iframes above the first such script load right away, as before.

  The gateway sends the `src`, `srcdoc` and `onload` of these iframes as `data-inert-src`, `data-inert-srcdoc` and `data-inert-onload`, and `<web-fragment>` puts them back. So the host page and the gateway need the same version of `web-fragments`: with an older version in the page, for example while a deployment rolls out, these iframes stay empty.

  The `load` event of the fragment's window, and of `<web-fragment>`, now waits for these iframes too, for up to 10 seconds. It doesn't wait for iframes with `loading="lazy"`.

- [#385](https://github.com/web-fragments/web-fragments/pull/385) [`ceaac8b`](https://github.com/web-fragments/web-fragments/commit/ceaac8bbd408347f316e8e59bf5c7ed562350035) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): don't let browsers revalidate a pierced page with the app shell's `ETag`

  A page with a pierced fragment was sent with the app shell's `ETag` and `Last-Modified` headers. When the browser revalidated the page with them, the app shell answered `304 Not Modified`, and the browser kept showing the old fragment, even after the fragment was redeployed.

  Now the gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) handles a pierced page like this:

  - it doesn't send the app shell's `ETag` and `Last-Modified` with the page, because they don't describe the fragment in it;
  - it drops `If-None-Match`, `If-Modified-Since`, `Range` and `If-Range` from the request that goes to the app shell, so it always gets the app shell's full html to pierce the fragment into.

  Responses that the gateway doesn't pierce keep their validators and revalidate as before.

  To drop those request headers, `getWebMiddleware()` now calls `next()` with the request to send to the app shell. Cloudflare Pages' `next()` and `getNodeMiddleware()` already use it. If your `next()` fetches the original request itself, make it use the request it's given:

  ```js
  // before
  middleware(request, () => env.ASSETS.fetch(request));
  // after
  middleware(request, (shellRequest = request) => env.ASSETS.fetch(shellRequest));
  ```

  If it doesn't, the gateway logs a warning once when the app shell answers a pierced page with a `304`.

- [#425](https://github.com/web-fragments/web-fragments/pull/425) [`b39af67`](https://github.com/web-fragments/web-fragments/commit/b39af67b7ed8e6ccca8590672c5544b7c5209538) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run the scripts of a pierced fragment in document order

  In a pierced fragment, scripts didn't wait for the external scripts before them. An inline script that uses a library from a `<script src>` above it ran before the library had loaded, and failed:

  ```html
  <script src="/library.js"></script>
  <script>
  	library.init(); // ReferenceError: library is not defined
  </script>
  ```

  Like in a document, a `<script src>` without `async` or `defer` now runs before the scripts after it, which still download in parallel. `document.readyState` stays `'loading'` until these scripts have run. Fragments that aren't pierced already worked this way.

  Legacy `<script for="…" event="…">` elements, which browsers never run, no longer keep a fragment from firing `DOMContentLoaded`, with or without `defer`.

- [#442](https://github.com/web-fragments/web-fragments/pull/442) [`35f1659`](https://github.com/web-fragments/web-fragments/commit/35f1659c723752496879b35e43771217a7c6d200) Thanks [@ezherulutas](https://github.com/ezherulutas)! - `web-fragments/gateway/node`: an app that sends its response with `stream.pipeline()` behind `getNodeMiddleware()` no longer makes Node.js print a false `MaxListenersExceededWarning`:

  ```js
  app.use(getNodeMiddleware(gateway));
  app.get('/', (req, res) => stream.pipeline(body, res, () => {}));
  ```

- [#333](https://github.com/web-fragments/web-fragments/pull/333) [`d6e5269`](https://github.com/web-fragments/web-fragments/commit/d6e52693bb6fb429e6f2284b0610449509f747cb) Thanks [@IgorMinar](https://github.com/IgorMinar)! - `web-fragments` is now tested with Playwright 1.65.2 in Chromium 159, Firefox 159 and WebKit 27.2 (previously Chromium 139, Firefox 140 and WebKit 26.0)

- [#498](https://github.com/web-fragments/web-fragments/pull/498) [`a432f23`](https://github.com/web-fragments/web-fragments/commit/a432f23f7dbde8dd01edb3eb968ab1098a447685) Thanks [@akysil](https://github.com/akysil)! - fix(elements): run scripts inserted with `range.insertNode()` and `range.surroundContents()` in the fragment

  When fragment code inserted a script through a `Range`, the script ran in the host page's window instead of the fragment's, and the globals it created leaked into the host page. Such scripts now run once, in the fragment, like scripts inserted with `append()`:

  ```js
  // in a fragment: the script now runs in the fragment's window
  const range = document.createRange();
  range.selectNodeContents(container);
  range.insertNode(script);
  ```

  This covers ranges from `document.createRange()` and `new Range()`, their clones, and scripts inside an inserted element.

- [#376](https://github.com/web-fragments/web-fragments/pull/376) [`23a2cf2`](https://github.com/web-fragments/web-fragments/commit/23a2cf25c532f617b42fa037d28f92bc363bafea) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run fragments' `requestAnimationFrame()` callbacks in Firefox

  A fragment's `requestAnimationFrame()` callbacks never ran in Firefox, because Firefox doesn't run them in the reframed iframe, the hidden iframe that runs the fragment's scripts. Animation frames are now scheduled on the main window in every browser. This fixes React 19 streamed content (for example a `<Suspense>` boundary resolved by a React Router loader) staying hidden in a pierced fragment in Firefox.

- [#384](https://github.com/web-fragments/web-fragments/pull/384) [`b977a35`](https://github.com/web-fragments/web-fragments/commit/b977a35f371a0583767ed0a8781e3d2bf26f42fe) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run inline scripts that get their text after they're inserted

  A streamed fragment response sometimes ends a chunk right after an opening `<script>` tag. The script was then inserted without any text, and it never ran once its text arrived, so the fragment intermittently missed some of its scripts. In Qwik 1 fragments loaded after the page, this lost Qwik's event registration, and the fragment didn't resume. Now, like in browsers, such a script runs in the fragment once its text is inserted, and never in the main window:

  ```js
  // in a fragment
  const script = document.createElement('script');
  document.body.appendChild(script); // nothing runs yet
  script.appendChild(document.createTextNode('console.log("runs now")'));
  ```

- [#553](https://github.com/web-fragments/web-fragments/pull/553) [`34f4777`](https://github.com/web-fragments/web-fragments/commit/34f47777af3c0180a768e7373e1a6ce37d373312) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): say which fragment failed to load, and why

  The error that `<web-fragment>` throws when it can't set up the fragment realm, the JavaScript realm for the fragment's scripts, now starts with that and names the fragment. The hidden iframe that provides the realm is now called the reframed iframe, so that it isn't mistaken for an iframe in the fragment's own content. If your error reporting matches this message, update it:

  ```diff
  -Reframed IFrame init error!
  -IFrame loaded unexpected content for https://example.com/cart!
  +Fragment realm init error!
  +Loading fragment "com.example.cart" failed. The reframed iframe loaded unexpected content for https://example.com/cart!
  ```

- [#378](https://github.com/web-fragments/web-fragments/pull/378) [`cdf585e`](https://github.com/web-fragments/web-fragments/commit/cdf585e7eacad4ac275395b8410958bbfb268754) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): give fragment nodes the right `ownerDocument` and `getRootNode()` whichever window reaches them first

  In Chromium, a node's JavaScript object is created by the window whose code reaches the node first. When fragment code first reached a node through its own `MutationObserver` or `IntersectionObserver` callback, the node didn't get Web Fragments' DOM patches: `node.ownerDocument` returned the app shell's document instead of the fragment's `document`, and `node.getRootNode()` returned the shadow root instead of `document`.

  ```js
  // inside a fragment
  new MutationObserver(([record]) => {
  	record.addedNodes[0].ownerDocument === document; // now true, was false
  }).observe(container, { childList: true });
  container.innerHTML = '<p>new</p>';
  ```

  This fixes client-side navigation in pierced Qwik 1 fragments, which sometimes failed with `Code(10)` and fell back to a full page load.

- [#377](https://github.com/web-fragments/web-fragments/pull/377) [`11fc14d`](https://github.com/web-fragments/web-fragments/commit/11fc14da77f776e9dce30c19ca8f8679b6663d10) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): make `document.createTreeWalker(document)` and `document.createNodeIterator(document)` traverse the fragment's DOM

  Inside a fragment, a `TreeWalker` or `NodeIterator` rooted at `document` used to walk the document of the reframed iframe (the hidden iframe that runs the fragment's scripts) instead of the fragment's DOM. They now walk the fragment's DOM, starting at `document.documentElement`, just as `document.querySelectorAll()` already does:

  ```js
  // inside a fragment
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
  walker.firstChild() === document.documentElement; // true
  ```

  This fixes Qwik 2 fragments, which walk `document` when they start, and failed to resume and to navigate client-side.

- [#381](https://github.com/web-fragments/web-fragments/pull/381) [`05e3704`](https://github.com/web-fragments/web-fragments/commit/05e370461f7e4f4d13d25aac840411e58b020ecd) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run fragments' view transition updates in Firefox

  Firefox never ran the update callback of `document.startViewTransition()` called by a fragment, so frameworks that apply a client-side navigation inside a view transition (such as Qwik City) changed the URL but never rendered the new page. A fragment isn't rendered by its own document, so its view transitions couldn't animate anything in any browser. Fragments now skip them, the same way browsers skip view transitions in hidden documents: the update callback runs, `ready` rejects with an `InvalidStateError` and `finished` resolves once the update is done.

  ```js
  // in a fragment
  const transition = document.startViewTransition(() => renderNextPage());
  await transition.updateCallbackDone; // the page is updated, in every browser
  ```

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`2105ed1`](https://github.com/web-fragments/web-fragments/commit/2105ed187e140b21ba9a201f50211571a177c443) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): stop the animation frames and media query listeners of a removed fragment

  When a `<web-fragment>` was removed, its `requestAnimationFrame()` loop went on, and its `matchMedia()` listeners stayed registered. Both also kept all of the fragment's memory. Now they end together with the fragment.

  ```js
  // inside a fragment: both end when the app shell removes the <web-fragment>
  matchMedia('(min-width: 600px)').addEventListener('change', updateLayout);
  requestAnimationFrame(function animate() {
  	draw();
  	requestAnimationFrame(animate);
  });
  ```

- [#296](https://github.com/web-fragments/web-fragments/pull/296) [`00b38dd`](https://github.com/web-fragments/web-fragments/commit/00b38dd371b8be8607ef314d734d20ef2bbaa9f9) Thanks [@lukasmatta](https://github.com/lukasmatta)! - fix(elements): `removeEventListener()` on a fragment's `document`, `<html>` or `<body>` removes the listener completely

  A fragment's listener on its `document`, `<html>` or `<body>` also receives events that target the host page's matching element, such as a `keydown` while nothing is focused. After `removeEventListener()`, the listener kept receiving those events.

  ```js
  // inside a fragment
  document.addEventListener('keydown', onKeydown);
  document.removeEventListener('keydown', onKeydown);
  // a keydown on the host page's <body> no longer calls onKeydown
  ```

- [#530](https://github.com/web-fragments/web-fragments/pull/530) [`4a575a0`](https://github.com/web-fragments/web-fragments/commit/4a575a02871955b5d3f4a29d3eaa2dc1bcd42402) Thanks [@azkhh](https://github.com/azkhh)! - fix(elements): keep loading a fragment after a stylesheet that is removed while it's loading, or never loads

  When a fragment that isn't pierced contained a stylesheet that was removed from the DOM before it had loaded, the rest of the fragment's html was never rendered, and the fragment never finished loading:

  ```html
  <script>
  	setTimeout(() => document.querySelector('#theme').remove(), 100);
  </script>
  <link id="theme" rel="stylesheet" href="/slow.css" />
  <!-- nothing after this point was rendered if slow.css took longer than 100 ms to load -->
  <main>...</main>
  ```

  The same happened when:

  - an element around the stylesheet was removed
  - the browser doesn't load the stylesheet, because it's `disabled`, has no valid `href`, or has a `type` other than `text/css`, also when a script changed that while the stylesheet was loading
  - a script replaced the stylesheet's `onload` or `onerror` while it was loading

  The fragment now keeps loading in all of these cases.

- [#352](https://github.com/web-fragments/web-fragments/pull/352) [`0ab5f51`](https://github.com/web-fragments/web-fragments/commit/0ab5f5186ff20f21dde33e792263317918d112b3) Thanks [@Jefftopia](https://github.com/Jefftopia)! - fix(elements): run fragment scripts once, and only where the browser would run them

  - Scripts with any JavaScript MIME type now run in the fragment, compared the way the browser compares them: `application/javascript`, `Text/JavaScript`, a type with surrounding spaces, or a legacy `language` attribute. Before, only an exact `text/javascript`, `module`, `importmap`, `speculationrules` or an empty type ran.
  - The fragment's copies of its scripts no longer run again in the host page when the host page moves a `<web-fragment>`, or when the fragment re-inserts one of its scripts. Inline scripts that the fragment inserts without text and fills in later no longer run in the host page either.
  - A copy of a script that already ran (for example from `cloneNode()`) doesn't run again, as outside of a fragment. A data block whose type is changed to JavaScript still runs when it's re-inserted or replaced with a copy, as consent managers and lazy loaders expect.

- [#428](https://github.com/web-fragments/web-fragments/pull/428) [`d7c1765`](https://github.com/web-fragments/web-fragments/commit/d7c1765454491a5fd0d6942438e2f1788588d5c7) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): keep loading a fragment after an external script removes itself

  When a fragment that isn't pierced contained an external script that removed itself from the DOM, the rest of the fragment's html was never rendered, and the fragment never finished loading:

  ```html
  <script src="/setup.js"></script>
  <!-- nothing after this point was rendered if setup.js runs document.currentScript.remove() -->
  <main>...</main>
  ```

  The fragment now keeps loading.

- [#507](https://github.com/web-fragments/web-fragments/pull/507) [`1ca4554`](https://github.com/web-fragments/web-fragments/commit/1ca4554f17ecdfcefed8c2c09d96154a143f6db2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): explain how to get URLPattern in a Service Worker

  The gateway matches route patterns with `URLPattern`. In a Service Worker gateway running in a browser without it (Firefox before 142, Safari before 26), the gateway tried to load the polyfill, which Service Workers can't import, and its error talked about Node.js. It now says what to do instead: import the polyfill at the top of the Service Worker, before the gateway.

  ```js
  // sw.js
  import 'urlpattern-polyfill';
  import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';
  ```

- [#467](https://github.com/web-fragments/web-fragments/pull/467) [`87d3fcd`](https://github.com/web-fragments/web-fragments/commit/87d3fcd8dbff896d11acdac78c097da1d509c7dd) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): run the scripts that a custom element appends to its shadow root in the fragment

  A script that a custom element of a fragment inserted with `append()`, `prepend()` or `replaceChildren()` of its shadow root ran in the app shell's window, where it found none of the fragment's globals:

  ```js
  // in a fragment
  customElements.define(
  	'cart-badge',
  	class extends HTMLElement {
  		constructor() {
  			super();
  			this.attachShadow({ mode: 'open' });
  		}
  		connectedCallback() {
  			const script = document.createElement('script');
  			script.textContent = 'cart.showBadge()'; // ReferenceError: cart is not defined
  			this.shadowRoot.append(script);
  		}
  	},
  );
  ```

  Now it runs in the fragment, like a script that `appendChild()` inserts. In Firefox and Safari, that needs a shadow root which the element attaches in its constructor. These three methods still run a script in the app shell's window for a shadow root that is attached later, or that belongs to another element, such as a `<div>`: use `appendChild()` or `insertBefore()` there.

- [#508](https://github.com/web-fragments/web-fragments/pull/508) [`182d0f4`](https://github.com/web-fragments/web-fragments/commit/182d0f4ea8dcd49b6f184c417e55e5896a9d2a69) Thanks [@fazal-bhinder](https://github.com/fazal-bhinder)! - fix(gateway): call `onSsrFetchError` for error responses to soft navigations

  When a fragment endpoint answers a soft navigation of `<web-fragment>` with a 4xx or 5xx status, the gateway now calls the
  fragment's `onSsrFetchError` and serves its response, like it does on a pierced page. Previously the endpoint's response
  went to the browser unchanged, so an error template was only shown on a full page load.

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	// ...
  	// now also shown when a soft navigation within the fragment fails
  	onSsrFetchError: () => ({
  		response: new Response('<p>The cart is unavailable.</p>', { headers: { 'content-type': 'text/html' } }),
  	}),
  });
  ```

  Nothing changes for assets, and for the requests that a fragment makes itself: they still get the endpoint's response with
  its real status.

- [#429](https://github.com/web-fragments/web-fragments/pull/429) [`7abf256`](https://github.com/web-fragments/web-fragments/commit/7abf256ee4b644a22e34965f9d1239bdfaf1bf11) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(elements): keep rendering a fetched fragment after external scripts that browsers don't wait for

  A fragment that wasn't pierced, for example after a soft navigation, stopped rendering at an external script with a type that isn't JavaScript. Consent managers use such scripts:

  ```html
  <script type="text/plain" data-consent="analytics" src="/analytics.js"></script>
  <p>This now renders.</p>
  ```

  External module scripts with a type such as `type="MODULE"` stopped the fragment in the same way.

- [#311](https://github.com/web-fragments/web-fragments/pull/311) [`f40e1ac`](https://github.com/web-fragments/web-fragments/commit/f40e1ac7e85286cff1f2071ad461adc72c9719a5) Thanks [@bycorekci](https://github.com/bycorekci)! - Fix listener leak when a `<web-fragment>` is removed: listeners that the fragment registered on its `window` (for example `resize`, `popstate`, and the history listeners Web Fragments adds for each fragment) are now removed from the host page as soon as the `<web-fragment>` element is removed. Previously this cleanup relied on the `unload` event of the reframed iframe (the hidden iframe that runs the fragment's scripts), which Chromium blocks, so in Chrome and Edge those listeners kept running, and kept the removed fragment's memory alive. Web Fragments no longer adds an `unload` listener to the fragment iframe, which also stops the related permissions policy warning in Chromium's console.

- [#256](https://github.com/web-fragments/web-fragments/pull/256) [`46155b2`](https://github.com/web-fragments/web-fragments/commit/46155b2bdeb525eafdad64094909f738326efda9) Thanks [@kanashimia](https://github.com/kanashimia)! - fix(elements): don't install a fork of `writable-dom` from GitHub

  Installing `web-fragments` no longer fetches and builds a fork of `writable-dom` from GitHub, so installs are faster and work in environments without GitHub access.

- [#331](https://github.com/web-fragments/web-fragments/pull/331) [`e4d253a`](https://github.com/web-fragments/web-fragments/commit/e4d253ab52aee14f015d69491dd33733ffa56494) Thanks [@IgorMinar](https://github.com/IgorMinar)! - Fix fragment listeners that kept running in Safari: when a fragment adds a listener to its `window` or `document`, Web Fragments registers a copy on the host page and removes it through an abort signal. In Safari that signal could be garbage collected while the listener was still registered, so aborting the `AbortSignal` passed to `addEventListener()`, or removing the `<web-fragment>`, didn't remove the listener.

- [#296](https://github.com/web-fragments/web-fragments/pull/296) [`145c5f6`](https://github.com/web-fragments/web-fragments/commit/145c5f63d2684caf3e0b0eec552445477a2c1ab0) Thanks [@lukasmatta](https://github.com/lukasmatta)! - fix(elements): run a fragment's event listeners in its zone.js zones, so Angular fragments update their views

  In an Angular fragment that uses zone.js, `(click)` and other event handlers updated the component state, but the view didn't update until something else ran change detection. Every listener that a fragment adds now runs in the fragment's own Angular zone, like in a standalone app.

  It doesn't matter what the listener's target is or how it was created. This covers the fragment's `window` and `document`, elements that Angular renders or hydrates from server-rendered HTML, elements inside a nested shadow root, elements that aren't attached to the page yet, and other objects such as the result of `matchMedia()`:

  ```js
  // inside an Angular fragment
  const button = template.content.cloneNode(true).querySelector('button');
  button.addEventListener('click', onClick); // runs in the fragment's Angular zone
  container.append(button);
  ```

  If the app shell uses zone.js too, its listeners keep running in its own zones, also when their target is an element inside a fragment. The app shell can load zone.js before Web Fragments, or shortly after while the page is loading. Loading zone.js lazily later on isn't supported. See [Using zone.js](https://web-fragments.dev/documentation/elements#using-zonejs).

## 0.8.2

### Patch Changes

- [#279](https://github.com/web-fragments/web-fragments/pull/279) [`32dbfd6`](https://github.com/web-fragments/web-fragments/commit/32dbfd6f54fd648400823d3e3b13edd96c6866ec) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(client): improve pierced preserveStyle resiliency

  In more complex applications, especially those relying on constructed stylesheets, it was possible to for CSS stylesheets to get corrupted during the portaling operation (when pierced fragment is being moved into the newly constructed CSR-ed DOM of the host application).

  This change makes the portaling operation much more resilient and avoids most of the problems.

  Interestingly, we now do employ the atomic DOM move API (`moveBefore`), which falls a bit short for our needs as it causes the styles to be reloaded during the move operation. This change works around that shortcoming.

  This change also introduces better support for adoptedStylesheets and CSS stylesheets in general.

- [#267](https://github.com/web-fragments/web-fragments/pull/267) [`85697c6`](https://github.com/web-fragments/web-fragments/commit/85697c6ab26f6a1679c7ae040f6330b12ab0d30a) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): close tag in reframed init HTML response

  We've observed that some middlewares append strings to the reframed init html. Simple append results in the new string becoming part of the title which is causes problems for reframed library as well as the injected code/html as that's not how it was intended to be used.

  By closing the title tag, even though not needed by the browser, the html becomes more resilient.

- [#219](https://github.com/web-fragments/web-fragments/pull/219) [`11f47f3`](https://github.com/web-fragments/web-fragments/commit/11f47f301b470161825ea873aafdeeb6d44a4be7) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: move the default WF styles into an injected inline style sheet

  Instead of using a constructed style sheet, we now inject the styles into the response as an inline style sheet.

  This prevents FOUC during bootstrap and also simplifies the code.

## 0.8.1

### Patch Changes

- [#253](https://github.com/web-fragments/web-fragments/pull/253) [`8cde51e`](https://github.com/web-fragments/web-fragments/commit/8cde51e2f38543f96950252f841bede58a4ebfe2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): correctly insert shadow root between web-fragment and web-fragment-host during piercing into SSR-ed host

  Before this fix, piercing into SSR-ed host would not work because the shadow root was not inserted between the web-fragment and web-fragment-host elements.

  This was due to us having two code paths where this logic happens and only the WASM HTMLRewriter implementation was inserting the shadow root.

## 0.8.0

### Minor Changes

- [#230](https://github.com/web-fragments/web-fragments/pull/230) [`dc26df0`](https://github.com/web-fragments/web-fragments/commit/dc26df02ec4896f75f35d98ca5332328fd6c41c1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): enable fragments to configure their own Content Security Policy (CSP)

  With FragmentConfig#iframeHeaders, fragments can now configure their own Content Security Policy (CSP). See: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP

  This feature is very useful in enabling fragments to make their CSP more strict or relaxed based without requiring the entire fragment federation to have a single CSP policy.

  Important: The CSP configured only applies to the script execution and does not affect the DOM operations. In fragments the script execution is isolated, but DOM is shared by all fragments and the host app. This means that the host app should be configured with a CSP that takes into account the DOM needs of all fragments (e.g. `img-src`), but the script execution and mainly allowing/disallowing `unsafe-eval` can be configured at the fragment level.

  Example usage:

  ```js
  fragmentGateway.registerFragment({
  	fragmentId: 'my-fragment',
    ...
    iframeHeaders: {
      'Content-Security-Policy': `connect-src 'self'; object-src 'none'; script-src 'self'; base-uri 'self';`,
  		...
  	},
  });
  ```

- [#230](https://github.com/web-fragments/web-fragments/pull/230) [`6b1af29`](https://github.com/web-fragments/web-fragments/commit/6b1af2975dcd8cd08af345050baf2803b2362a0d) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): add FragmentConfig#iframeHeaders support for configuring iframe headers

  The fragment config can now optionally include `iframeHeaders` key that can contain a `Record<string, string>` of header names and their values.

  This feature is useful to configure response headers for requests that come from initialization of the reframed iframe which powers the configured Web Fragment.

  For example, you could use this header to configure CSP policy for the iframe, or override any of the default headers set by the Web Fragments gateway.

  Example usage:

  ```js
  fragmentGateway.registerFragment({
  	fragmentId: 'my-fragment',
    ...
    iframeHeaders: {
  		'Some-Header': 'my value',
  		'another-header': 'my other value',
  	},
  });
  ```

### Patch Changes

- [#242](https://github.com/web-fragments/web-fragments/pull/242) [`c204c50`](https://github.com/web-fragments/web-fragments/commit/c204c5072052d3c975d1d3910753af1e60c5c6c6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): pass any fragment redirect responses to the client

  If a fragment returns a redirect response, the gateway should not follow this redirect, but instead should pass the redirect to the client, which can then decide to follow it.

  Previously the gateway would follow redirects returned by the fragment endpoint, which was not always safe, because it could result in situations the client was expected to receive the redirect and update window.location before making a new request to the server.

  If the gateway auto-follows redirects, the client will not be aware of them, and window.location will not get updated, resulting in the server assuming that the client performed a redirect when it hasn't.

  In the real world, this then results in hydration errors because the client and server get out of sync when it comes to the current URL.

  Additionally, if the gateway is composing streams during a pierced request, and the fragment endpoint returns a redirect, we must not follow the redirect and instead write a fragment init error into the composed stream because as mentioned above, the fragment client would get out of sync with the fragment server

  This change essentially reverts 6a8846a5759e72b7eb5854b63209f9a4d8f35005, which was made with good intentions but failed the test of time and real world usage.

- [#247](https://github.com/web-fragments/web-fragments/pull/247) [`1d970d2`](https://github.com/web-fragments/web-fragments/commit/1d970d25f741ba0b3cca9157e01b676485b028d6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - ci: add pkg.pr.new integration

  This way we can now publish preview npm packages from PRs for early testing.

- [#246](https://github.com/web-fragments/web-fragments/pull/246) [`3439f7c`](https://github.com/web-fragments/web-fragments/commit/3439f7c91e7d340c3b37b29c67633c7620dd0fcb) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): make browser API patching more resilient to defend against browser extensions

  Some browser extensions incorrectly patch browser APIs in ways that prevent Web Fragments from working correctly.

  The most recent offender is Dashlane password manager (https://www.dashlane.com/), which patches the `hasInstance` property of global constructors with non-configurable descriptors, which prevents further patching by WebFragments.

  To defend against such issues, WebFragments now catches patching errors, issues a warning including the error details, and continues patching the remaining APIs.

  It's likely that many applications will work just fine even with a few browser APIs unpatched, so this approach is preferable to fatal errors that crash the apps.

  Example warning:

  ```
  WebFragments: failed to patch `PublicKeyCredential[Symbol.hasInstance]`
  A browser extension might be interfering with the browser APIs...
  Some application functionality may not work as expected!
  Error: TypeError: Cannot redefine property: Symbol(Symbol.hasInstance)
      at Object.defineProperty (<anonymous>)
      at cf-fragments.4eb1694958c0444acce6.js:533:48
      at Array.forEach (<anonymous>)
      at cf-fragments.4eb1694958c0444acce6.js:531:174
      at HTMLIFrameElement.<anonymous> (cf-fragments.4eb1694958c0444acce6.js:895:34)
  Descriptor: {value: Proxy(Function), writable: false, enumerable: false, configurable: false}
  ```

- [#230](https://github.com/web-fragments/web-fragments/pull/230) [`dcf26e5`](https://github.com/web-fragments/web-fragments/commit/dcf26e5aeaf8f2a3cad0a09552414de2ac5d86b5) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(web-fragments): handle iframe errors due to x-frame-options=deny header more gracefully

  We now detect this scenario and show a helpful error in the console.

- [#230](https://github.com/web-fragments/web-fragments/pull/230) [`21cb50f`](https://github.com/web-fragments/web-fragments/commit/21cb50f339c997b6759c646a799db2b184fa73eb) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: throw WebFragmentError when we risk infinite iframe recursion during reframe init

  If the fragment gateway was not properly configured (e.g. the routePaths don't contain the main navigable url that starts a fragment), reframed creates an iframe which when loaded by the browser loads the original host html rather than the minimal reframed init html, which then causes a new nested fragment to be created which then repeats the process, resulting in an infinite recursion.

  This turns out to be a rather common user error, so to make it easier to diagnose and fix, we now detect it and throw an error.

- [#240](https://github.com/web-fragments/web-fragments/pull/240) [`515c1d6`](https://github.com/web-fragments/web-fragments/commit/515c1d6d3620d9512516d6369f3320b03ed8aa90) Thanks [@third774](https://github.com/third774)! - Proxy navigator.clipboard API to main window

## 0.7.2

### Patch Changes

- [#217](https://github.com/web-fragments/web-fragments/pull/217) [`10d948a`](https://github.com/web-fragments/web-fragments/commit/10d948a993b9efcf9502e8e38b01acdfafa83680) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: support media queries when preserving style sheets during piercing

## 0.7.1

### Patch Changes

- [#216](https://github.com/web-fragments/web-fragments/pull/216) [`584688b`](https://github.com/web-fragments/web-fragments/commit/584688bec4b0d2ad4425cd8163e6c00888590623) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: correctly update document.title

  Setting document.title should actually update the `<title>` element within the `<head>` of the fragment.

  And bound fragments should also update parent's document.title — for bound fragments the title is a shared state, just like window.location and history.

- [#215](https://github.com/web-fragments/web-fragments/pull/215) [`b2471fc`](https://github.com/web-fragments/web-fragments/commit/b2471fc74dc000fcd9db7a51a6b6f35f272ae6b9) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: correctly dispatch window.dispatchEvent on in the reframed context

  Since we register any window listeners onto the reframed shadowRoot, we also need to monkey patch the dispatchEvent method on the iframe window to dispatch events on the shadowRoot instead of the iframe window.

- [#213](https://github.com/web-fragments/web-fragments/pull/213) [`e7acc33`](https://github.com/web-fragments/web-fragments/commit/e7acc339748612ec747f7391b1ce933f14561d56) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: fix window.matchMedia to operate on the visible window/document

  By default they operate on the iframe, which returns non-sense values.

## 0.7.0

### Minor Changes

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`f5b7702`](https://github.com/web-fragments/web-fragments/commit/f5b7702c6c96c16713d61502fa264a11bfde978d) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: support soft navigation to fragments with conflicting urls

  The web-fragment element now appends `X-Web-Fragment-Id` header to all requests it makes to initiate a fragment.

  This header is then used by the gateway to enforce that a fragment match is made only if both the fragment ID and the request url match the information provided in the fragment configuration at registration time.

  If two or more fragments match current request's url, the gateway will route the request to the fragment with matching fragment ID.

### Patch Changes

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`0692192`](https://github.com/web-fragments/web-fragments/commit/06921928e3709c20fa48a2b1fb730925a8207425) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): workaround miniflare issue with decompressing zstd responses

  Works around https://github.com/cloudflare/workers-sdk/issues/9522

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`a9f38b8`](https://github.com/web-fragments/web-fragments/commit/a9f38b8d6f8217b17ebfb61a9280fe525332e6ed) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: add support for preload/prefetch/modulepreload links in web fragments

  These links need to execute in the reframed fragment context (iframe) and not in the main context, similar to how scripts execute.

  Without this fix, browsers might warn that preloaded scripts were not utilized by the application.
  This is because browsers don't understand that the scripts were actually executed in fragment's iframe.

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`7d9b350`](https://github.com/web-fragments/web-fragments/commit/7d9b350c51ab9779ae78967366d637867b0e39ea) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): workaround miniflare issue impacting compressed responses to subrequests

  Workaround for https://github.com/cloudflare/workers-sdk/issues/8004 which impacts only dev mode with miniflare.

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`df338f4`](https://github.com/web-fragments/web-fragments/commit/df338f4e9afa4d6f1de52075581144d7381f53e9) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): preserve response headers for soft nav and asset coming from a fragment endpoint

  Previously we mistakenly stripped them and returned a response with minimalistic response head and original body, which resulted in many useful headers missing.
  Most importantly this issue resulted in caching headers not being correctly relayed to the client.

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`c6ae1c6`](https://github.com/web-fragments/web-fragments/commit/c6ae1c65d7642f3b0162a089986ac32110ba8ee8) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): clone response before modifying it to prevent immutable response crashes

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`701dc2e`](https://github.com/web-fragments/web-fragments/commit/701dc2e3d9807b5a4fc311f75507baaeefba6d12) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: reframed iframe should have charset set to utf-8 by default

  We might want to make this configurable in the future but utf-8 is a good default as it's the most common.

- [#206](https://github.com/web-fragments/web-fragments/pull/206) [`1eaddff`](https://github.com/web-fragments/web-fragments/commit/1eaddff290b94b68640b47134095421f8ddcc496) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: default to passive event listeners for scroll-related events

  See https://dom.spec.whatwg.org/#default-passive-value

## 0.6.1

### Patch Changes

- [#204](https://github.com/web-fragments/web-fragments/pull/204) [`f405ab9`](https://github.com/web-fragments/web-fragments/commit/f405ab9faf2472832237e4e15b9a13d0d6c75dae) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: don't blow up on unknown elements during event retargeting

  We noticed that for example view transition pseudo elements can trigger
  a mapping error, which currently throws as a safeguard, but this prevents apps from working.
  So until we figure out how to handle this properly we now just warn rather than throw.

## 0.6.0

### Minor Changes

- [#199](https://github.com/web-fragments/web-fragments/pull/199) [`fe34626`](https://github.com/web-fragments/web-fragments/commit/fe3462683fc883744878f2b2cb39e035f6d253f1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: event system virtualization

  The current implementation is however overly simplistic and suffers from many flaws which break applications running in Web Fragments:

  - [x] listeners registered on `body` in a fragment are registered on `<wf-body>` which observes clicks within the body, but doesn't receive any events that are emitted by the browser on the real `<body>` element, for example `keypress` events (when no element is selected/focused)
  - [x] similarly, listeners registered on the `html` element are registered on `<wf-html>` element, and don't receive events triggered on the main `<html>` element, such as `blur` event
  - [x] listeners registered on `document` object are registered on the `shadowRoot` and don't receive events dispatched on the main `document`
  - [x] listeners registered on `window` object are registered on the main `window`, and while they do receive events that target the window, they don't reliably receive events that capture or bubble through the window because some events are not observable from outside of the shadow root boundary, or because the `target` of the event is `<web-fragment>` element as the outermost host of the shadow roots wrapping the fragment
    - [x] additional main context objects are exposed via the unpatched event object's properties, like `currentTarget`, `view`, etc
  - [x] `document.activeElement` doesn't properly point to an active element, if the element is main `body`, which is often used as the fallback element

  All these problems, result in fragment's with complex event listener registration usage to behave unreliably.

  ## Overview of the Web Fragment event system virtualization

  The Web Fragment event system virtualization is based on a few key characteristics:

  - all listeners, including `window`, `document`, `<html>`, and `<body>` are always registered within the shadow root of the fragment (using `shadowRoot`, `<wf-document>`, `<wf-html>`, and `<wf-body>` elements), this ensures that
    - all events are observable by capturing and bubbling listeners
    - shadow root DOM event retargeting doesn't mess with the events
  - listeners targeting `window`, `document`, `<html>`, and `<body>` have an additional retargeting proxy listener registered on the main `window`, `document`, `<html>`, and `<body>` element with the same registration options as the original
    - if an event is received by this retargeting proxy listener, if and only if the event targets one of `window`, `document`, `<html>`, or `<body>`, the listener should call the original listener registered by the fragment application, while patching the event to look like it was received on the event target of the registration
  - since listeners registered on `window` and `document` need to be called in the right order by events flowing through the shadowRoot during the capture or bubble phase, we introduced a new element `<wf-document>` which sole purpose is to act as an event target for the listeners targeting the document object, leaving the `shadowRoot` object available as the event target for listeners originally targeting the `window` object

  <!-- prettier-ignore -->
  ```
  [Main Window]
    ^   [Main Document]
    |     ^   <html>
    |     |     ^   <head></head>
    |     |     |   <body>
    |     |     |     ^   <some app-shell elements...>
    |     |     |     |         <web-fragment>
    |     |     |     |             <!-- shadowRoot -->
    |     |     |     |                 <web-fragment-host>
    |     |     |     |                       <!-- shadowRoot -->
    |     |     |     |                           ^ window: register native listener + retargeting proxy listener
    ﹂------------------------------------------------------------------------------------------------------------------ꜚ
          |     |     |                           <wf-document>
          |     |     |                             ^ document: register native listener on shadowRoot + retargeting proxy listener
          ﹂------------------------------------------------------------------------------------------------ꜚ
                |     |                           <wf-html>
                |     |                               ^ register native listener + retargeting proxy listener
                ﹂---------------------------------------------------------------------ꜚ
                      |                                 <wf-head></wf-head>
                      |                                    ^ register native listener
                      |                                 <wf-body>
                      |                                    ^ register native listener + retargeting proxy listener
                      ﹂---------------------------------------------------------------------ꜚ
                                                              <some elements within a fragment...>
                                                                  ^ events registered here don't need any special handling
  ```

### Patch Changes

- [#199](https://github.com/web-fragments/web-fragments/pull/199) [`60e594e`](https://github.com/web-fragments/web-fragments/commit/60e594e856a73c4c11f3761362aa0b1c9f50a10e) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: set good default css display styles for wf-\* elements

  wf-html and wf-body should be display:block, and wf-head should be display:none.

- [#199](https://github.com/web-fragments/web-fragments/pull/199) [`142763a`](https://github.com/web-fragments/web-fragments/commit/142763af93ffc7af52fafa82325ea56c32047925) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): don't modify fragment request headers

  The request might be immutable in some environments.

- [#199](https://github.com/web-fragments/web-fragments/pull/199) [`8eb14c1`](https://github.com/web-fragments/web-fragments/commit/8eb14c1daed7c5f6c2568c6012fb517187a1d0b6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: don't minify the source code in the npm package + ship source maps

  To make debugging easier, we no longer minify the code in the npm package.

- [#199](https://github.com/web-fragments/web-fragments/pull/199) [`6a8846a`](https://github.com/web-fragments/web-fragments/commit/6a8846a5759e72b7eb5854b63209f9a4d8f35005) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): automatically follow redirects returned by the fragment endpoint

  If the fragment endpoint returns a redirect in response to a fetchFragment call,
  the gateway will automatically follow this redirect.

## 0.5.1

### Patch Changes

- [#189](https://github.com/web-fragments/web-fragments/pull/189) [`a9b8eb6`](https://github.com/web-fragments/web-fragments/commit/a9b8eb64db19879b77a8ccd1bfc15e6d9c8bafa8) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: make it possible to register a fragment endpoint as a fetcher function

  Fragments can now be registered using a url or function that matches the standard Fetch API.

  This enables more flexibility when connecting to fragment endpoints.
  On Cloudflare specifically this means that a gateway can connect to a fragment using a service binding.

- [#188](https://github.com/web-fragments/web-fragments/pull/188) [`1dfe801`](https://github.com/web-fragments/web-fragments/commit/1dfe801cf696cc13c854c1ca9b3989165b69beeb) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: window.load event should be fired after all resources, mainly images load

  Previously we thought that it would be a bit messy to wait for all images to load, but it turns out to be quite simple, and that's what this change implements.

  As for other resource types, we don't need to worry about scripts and styles as those have loaded already.

  It's possible that there are some other resource types we should wait for, and we can add support for those as we discover them causing issues.

  Fixes #36

## 0.5.0

### Minor Changes

- [#181](https://github.com/web-fragments/web-fragments/pull/181) [`0bf2dd1`](https://github.com/web-fragments/web-fragments/commit/0bf2dd13eac50f761157dabf250d2e93c0f040bc) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: add support for piercing fragments into static/SSRed app shell

  Previously piercing was only supported when the app shell was client-side rendered.

  With this change, fragments are pierced (embedded) into the app shell by the gateway even in the cases when the app shell is static or SSRed html.

  On the client side, the pierced fragment is then adopted into the surrounding `<web-fragment>` element without any DOM moves (portaling).

  This change not only enables SSRed app shell use-cases, but is also a prerequisite for nesting fragments which is something we'd like to support in the future.

  This change required moving around quite a few pieces of code both on the gateway and in the elements.
  I cleaned up some of the code along the way, including making most of the web-fragment-host APIs private.

### Patch Changes

- [#187](https://github.com/web-fragments/web-fragments/pull/187) [`889b501`](https://github.com/web-fragments/web-fragments/commit/889b5013b135bf0c6717dea9b5bb9f8f7913e627) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: speed up web-fragment initialization by caching the reframed iframe document using cache-control headers

  We now set Cache-Control headers on the HTTP response that serves the empty iframe document which is needed to correctly initialize window.location in the reframed context.

  With these headers we now cache the network response for 1 hour, and afterwards we revalidate the response via stale-while-revalidate strategy: https://web.dev/articles/stale-while-revalidate

  This gives us significant performance benefits (shaves off 150-250ms in real world scenarios), while we still retain the ability to change the iframe's content in case a need arises in the future.

- [#187](https://github.com/web-fragments/web-fragments/pull/187) [`0fd7294`](https://github.com/web-fragments/web-fragments/commit/0fd72944bb8bbcf9c6e1caee2a45602b42025fa7) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: speed up non-pierced fragment initialization by optimizing iframe creation

  Previously, for non-pierced fragments, we'd first fetch the fragment's html and then we'd initialize the iframe used for reframing.
  The iframe always needs to make a fetch request to the server, so this would cause a sequence of two waterfall http requests for each fragment slowing down the initialization.

  It turns out that it's not necessary to wait, and we can initialize the iframe early on, potentially parallelizing the initialization.

  While I was at it, I cleaned up a bunch of stuff in reframed that was no longer relevant.

- [#187](https://github.com/web-fragments/web-fragments/pull/187) [`0d623ff`](https://github.com/web-fragments/web-fragments/commit/0d623ff797cfc1691e727d8a7ead93c173945ca1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: fire onload event without the 2s delay

  Previously we fired the window.onload even in the reframed context after a 2 second delay.
  This delay was arbitrary, and only slowed down SPAs or simple SSRed rendered apps.
  The delay was removed in favor of setTimeout without a delay.

  Eventually we'd like to fire this even correctly when all subresources load.
  Some more research is needed on how to do that efficiently and reliably.

- [#181](https://github.com/web-fragments/web-fragments/pull/181) [`c642347`](https://github.com/web-fragments/web-fragments/commit/c6423479636f6b601d42f92a3a9d55764d59d078) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(web-fragment): support DOMContentLoaded and load events

- [#181](https://github.com/web-fragments/web-fragments/pull/181) [`4c4f1b7`](https://github.com/web-fragments/web-fragments/commit/4c4f1b7fc486cafa70c847927ecc3a69cf823a1f) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(web-fragment): make pierced fragment's iframe consistent with fetched fragment

  When a fragment is pierced rather than fetched during soft navigation, it should behave exactly the same.

  With this fix the iframe's name is prefixed with "wf:" and the iframe#src is relative.

  The tests for these changes are in the next commit which tests pierced and non-pierced fragments on CI.

## 0.4.6

### Patch Changes

- [#183](https://github.com/web-fragments/web-fragments/pull/183) [`bbd8506`](https://github.com/web-fragments/web-fragments/commit/bbd850635f6b2e4bb987549da0525bc94742ec97) Thanks [@rnguyen17](https://github.com/rnguyen17)! - add support for search params pattern matching in the gateway

- [#183](https://github.com/web-fragments/web-fragments/pull/183) [`5e56bd8`](https://github.com/web-fragments/web-fragments/commit/5e56bd858d1bede52f1273fc12a096f56ca09683) Thanks [@rnguyen17](https://github.com/rnguyen17)! - fix regression in prepareUnattachedInlineScript() in reframed.ts where empty scripts were not being added to the iframe

## 0.4.5

### Patch Changes

- [#172](https://github.com/web-fragments/web-fragments/pull/172) [`957c06a`](https://github.com/web-fragments/web-fragments/commit/957c06ab2fe4faf4570f3edf517574654bf25435) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa)! - feat: replace prePiercingStyles and prePiercingClassNames with ¨piercing¨ prefix

  These APIs were originally misnamed, so this change corrects it.

  Piercing is the process of inserting a fragment into the initial payload, and there isn´t such thing as "prepiercing" stage in the fragment´s lifecycle.

  The change was made a backwards compatible way.

- [#182](https://github.com/web-fragments/web-fragments/pull/182) [`177a53a`](https://github.com/web-fragments/web-fragments/commit/177a53a692824bcb2d63b6ba2cdd88611f29aebc) Thanks [@rnguyen17](https://github.com/rnguyen17)! - Fix inert scripts being incorrectly evaluated multiple times on DOM insertion

## 0.4.4

### Patch Changes

- [#168](https://github.com/web-fragments/web-fragments/pull/168) [`4310b73`](https://github.com/web-fragments/web-fragments/commit/4310b735584e3e738b12c8c2fdd74b98459af048) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: make writabledom a npm devDependency rather than dependency

  We bundle it in, so there is no need to have it installed by the clients.

  This resolves issues with installations that struggled with the github: protocol we use with this dep.

- [#168](https://github.com/web-fragments/web-fragments/pull/168) [`6af4011`](https://github.com/web-fragments/web-fragments/commit/6af40111c39bfba3079d7776fd2fde9843723330) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: correctly report clientWidth and clientHeight on document.documentElement

  We previously reported 0 because the wf-\* elements don't have width.

  Now we proxy to the main document to get the document (and body) width and height.

## 0.4.3

### Patch Changes

- [#165](https://github.com/web-fragments/web-fragments/pull/165) [`d4a7b58`](https://github.com/web-fragments/web-fragments/commit/d4a7b58669301ba2bef87b592be2ad2b457475e2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): strip <!doctype> tags from fragment responses

  Nested doctype tags might cause some browsers to complain or choke (e.g. Firefox in some cases).

  Browsers don't materialize this tag in the DOM anyway so it should be ok to strip them (if it's nested within other elements).

## 0.4.2

### Patch Changes

- [#164](https://github.com/web-fragments/web-fragments/pull/164) [`868eb94`](https://github.com/web-fragments/web-fragments/commit/868eb94bceb808e7c43f2908b1ecec3f96f8a9f3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): disable conditional http requests when fetching a fragment to pierce

  When piercing, we always need the fragment to return a response body.

  For this reason we must disable conditional http requests when piercing by not relaying if-none-match and if-modified-since headers to the fragment endpoint.

  This change also contains a small change to the node adapter, so that it doesn't crash when it encounters a 304 response from the shell.

- [#163](https://github.com/web-fragments/web-fragments/pull/163) [`9f81559`](https://github.com/web-fragments/web-fragments/commit/9f815591aba39623131dc99b49827b428e2eb0a4) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: Document#documentElement, #head, and #body should fall back on the firstChildElement of fragment's shadowRoot

  We currently don't guarantee that wf- elements will be present in DOM so we need a fallback in case they are not there.

- [#136](https://github.com/web-fragments/web-fragments/pull/136) [`6c2d0ee`](https://github.com/web-fragments/web-fragments/commit/6c2d0ee7283e4615c693546981ecb50e54624a29) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: improve support for document.currentScript and execution of scripts

  All non-module scripts (inline and external) can now read the document.currentScript reference.

  Internally we map the call to from the executing script's element to it's inert source element present in the reframed DOM.

  This change also includes improvements to how we append, clone, and execute scripts to virtualize script loading more faithfully.

- [#136](https://github.com/web-fragments/web-fragments/pull/136) [`34f9644`](https://github.com/web-fragments/web-fragments/commit/34f9644a2124be728934d9f7c0064a9e226ff2d6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: improve Node#getRootNode() and Node#ownerDocument compatibility

  Small changes to be html spec compliant.

  I also added tests to cover all the cases.

## 0.4.1

### Patch Changes

- [#159](https://github.com/web-fragments/web-fragments/pull/159) [`e05bcb6`](https://github.com/web-fragments/web-fragments/commit/e05bcb6ca33ee5374d0f4dad099f910d81a6e627) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: correctly handle hard navigations and reloads from fragments

  Previously a hard navigation (`location.href = '/new-url'`) or location reload (`location.reload()`)
  within a (bound) fragment would result in this fragment getting into a broken state.

  The root cause was that navigation would cause the reframed iframe reloaded,
  unloading all JS code but the DOM remained unchanged.

  This resulted in broken UX.

  With this change any hard navigation or reload within a bound fragment will
  be propagated to the main window, causing a hard navigation or reload in the app shell.

  It's a bit unclear what should happen when this kind of navigation happens in an unbound fragment.
  For this reasons, we only empty the fragment DOM for now and log a warning.

## 0.4.0

### Minor Changes

- [#148](https://github.com/web-fragments/web-fragments/pull/148) [`f68f01d`](https://github.com/web-fragments/web-fragments/commit/f68f01d5e3b119f17e422374e29d24c3fc64c365) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: clean up the web-fragments API surface

  BREAKING CHANGES: there are several breaking changes in this change that reshape the API surface of the package. All of them are syntactic and should be easy to absorb.

  Notably:

  - the `web-fragments/elements` entry point was now simplified to just `web-fragments`
  - the `FragmentOutlet` class and `<fragment-outlet>` custom element were renamed to `WebFragment` and `<web-fragment>` respectively
  - the `FragmentHost` class and `<fragment-host>` custom element were renamed to `WebFragmentHost` and `<web-fragment-host>` respectively, and more importantly are now considered an implementation detail which app developers shouldn't interact with
  - the `register` function was renamed to `initializeWebFragments`

  These changes result in the current code that looks like:

  ```js
  import { register, FragmentOutlet } from 'web-fragments/elements';

  register();

  // imperative use:
  const fragment = new FragmentOutlet();
  fragment.setAttribute('fragment-id', 'someId');
  document.body.appendChild(fragment);

  // declarative use:
  <fragment-outlet fragment-id="someId"></fragment-outlet>;
  ```

  to now turn into a more easy to follow version:

  ```js
  import { initializeWebFragments, WebFragment } from 'web-fragments';

  initializeWebFragments();

  // imperative use:
  const fragment = new WebFragment();
  fragment.setAttribute('fragment-id', 'someId');
  document.body.appendChild(fragment);

  // declarative use:
  <web-fragment fragment-id="someId"></web-fragment>;
  ```

- [#139](https://github.com/web-fragments/web-fragments/pull/139) [`816e88b`](https://github.com/web-fragments/web-fragments/commit/816e88b187d91e76032dc3c7d015a971810708d9) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): prefix <html>, <head>, and <body> tags in fragment response as <wf-html>, <wf-head>, and <wf-body>

  The gateway now rewrites fragment html so that any <html>, <head>, and <body> tags are replaced with <wf-html>, <wf-head>, and <wf-body> tags.

  DOM doesn't allow duplicates of these three elements in the document, and the main document already contains them.

  We need to replace these tags, to prevent the DOM from silently dropping them when the content is added to the main document.

- [#142](https://github.com/web-fragments/web-fragments/pull/142) [`973a8d8`](https://github.com/web-fragments/web-fragments/commit/973a8d851bcfaebd784d0b8cbb98892233be84e7) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(web-fragments): all fragments have css style display:block and position:relative set on the host

  Since fragments usually contain other block elements they should be rendered as block rather than inline.

- [#145](https://github.com/web-fragments/web-fragments/pull/145) [`75b1714`](https://github.com/web-fragments/web-fragments/commit/75b1714d68b4374129c89dc0544876b800cea49c) Thanks [@IgorMinar](https://github.com/IgorMinar)! - dev: merge the reframed library into the web-fragments package

  The standalone reframed package is now deprecated.
  Since it's unlikely that anyone used it directly it's unlikely that anyone will be impacted by this change.

  Over the course of the development we realized that reframed as a standalone library doesn't make sense.
  Reframing and the reframed library requires ShadowDOM and the gateway and without the rest of web-fragments it provides very little utility.
  On the other hand, keeping the library as a separate package creates unnecessary overhead and friction.

  For these reasons we decided to keep the library just as an implementation detail of web-fragments.

- [#142](https://github.com/web-fragments/web-fragments/pull/142) [`0cfd504`](https://github.com/web-fragments/web-fragments/commit/0cfd50415f33200e867955eedaed2c160074ee9b) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat(gateway): make it possible for fragments to opt out of piercing

  Occasionally fragments might want to be initialized only from the client.

  FragmentConfig now makes it possible to opt-out of piercing via `piercing: false`:

  ```ts
  fragmentGateway.registerFragment({
    fragmentId: fragmentId,
    piercing: false,
    routePatterns: [`/.../:_*`],
    endpoint: '...'
    prePiercingClassNames: ['...'],
  });
  ```

### Patch Changes

- [#142](https://github.com/web-fragments/web-fragments/pull/142) [`7683f43`](https://github.com/web-fragments/web-fragments/commit/7683f43f6faf7822b4f6127de18a18f776ffa46e) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): Node middleware adapter handles resp.end() correctly

  The Node middleware adapter now correctly handles the cases where the response
  is flushed with resp.end() without prior calls to resp.writeHead().

  This bug was impacting Vite which uses the following pattern:

  ```js
  res.statusCode = 200;
  res.end(content);
  ```

- [#154](https://github.com/web-fragments/web-fragments/pull/154) [`fc3a287`](https://github.com/web-fragments/web-fragments/commit/fc3a2878439a507e924cbc5c81dc002a1658a603) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: web-fragment element now uses shadowRoot to contain web-fragment-host

  This is mainly to create a better abstraction and remove some noise from the DOM tree.

  This does mean having two nested shadowRoots per fragment, but the overhead of these is insignificant.

- [#151](https://github.com/web-fragments/web-fragments/pull/151) [`08ba8db`](https://github.com/web-fragments/web-fragments/commit/08ba8dbd4d478adac036602a9f0cc3eda52a48e3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(gateway): make gateway compatible with node 20

  This is mainly to make it easier to use the gateway in wider range of environments.

- [#142](https://github.com/web-fragments/web-fragments/pull/142) [`fed5c71`](https://github.com/web-fragments/web-fragments/commit/fed5c71141fbe64cab87c053d6f1969ae171a8d6) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): don't create an superfluous browser history record in firefox

  In Firefox, an extra history record is created for iframes appended for at least one turn of the event loop (a task), which then have their `src` attribute set.

  To prevent bogus history records creation in Firefox, we ensure that reframed iframes are appended only once we set their `src` attribute.

- [#150](https://github.com/web-fragments/web-fragments/pull/150) [`b4b99bb`](https://github.com/web-fragments/web-fragments/commit/b4b99bb3b8aea446e7da5bd48fc5783d10b54069) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: add support for unbound fragments

  Unbound fragments are fragments that don't have their location, history, navigation, and routing bound to the shell application.

  This means that unbound fragments have independent history and navigation that is not represented in browsers address bar, and is not navigable via back and forward buttons/gestures.

  This kind of fragments are useful for auxiliary UI fragments that might have a complex inner state and routing but this state is ephemeral and doesn't need to be preserved during hard reloads.

  Good examples of these use-cases are chat bots, various side panels, assistants, etc.

- [#146](https://github.com/web-fragments/web-fragments/pull/146) [`3dc6469`](https://github.com/web-fragments/web-fragments/commit/3dc6469b388e44b4f18f064d9f1e51030f232efa) Thanks [@rnguyen17](https://github.com/rnguyen17)! - Because the main document can only have one html, head, and body element on the page, the browser will omit extra instances of those elements within the shadowRoot.

  Instead, a valid Document structure within the shadowRoot is provided via "fake" custom container elements injected by the gateway: wf-html, wf-head, and wf-body

  Application code that targets document.documentElement, document.body, and document.head should reference these custom container elements.

  Any CSS selectors used in document.querySelector and document.querySelectorAll are rewritten to selectively target these custom container elements as well.

  For example, `document.querySelector('html body.head')` will be rewritten to `document.querySelector('wf-html wf-body.head)`.

- [#154](https://github.com/web-fragments/web-fragments/pull/154) [`5999948`](https://github.com/web-fragments/web-fragments/commit/5999948ad98cd601213545646bee3609e3471b4a) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix: fragment's iframe now use fragment-id as its name

  This makes it easy to identify which fragment belongs to which web-fragment.

  Additionally, this also makes it easier to identify the JS context in chrome devtools.

## 0.3.0

### Minor Changes

- [#126](https://github.com/web-fragments/web-fragments/pull/126) [`6644f9d`](https://github.com/web-fragments/web-fragments/commit/6644f9daf739ed3036022264f6cef2f88af586ee) Thanks [@IgorMinar](https://github.com/IgorMinar)! - feat: refactor cloudflare middleware to a generic web and node middleware

  This enables the Web Fragments gateway to be used in many different contexts, including node.

  The node support means express, connect, vite, storybook can now be integrated with web fragments too.

  The node implementation simply uses the web implementation that is wrapped into a node-to-web adapter, which ensures feature parity with the web implementation.

  Lots of tests were added to ensure the middleware works as expected.

  There is a bunch of additional cleanup in this PR that was hard to extract into a separate PR.

  BREAKING CHANGE: The cloudflare middleware has been removed. The new middleware is a generic web and node middleware.

  To migrate update the existing CF middleware to web middleware:

  ```js
  import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

  const gateway = new FragmentGateway({ ... });

  const middleware = getWebMiddleware(gateway, { mode: 'development' });

  export const onRequest = async (context) => {
  	const { request, next } = context;

  	return await middleware(request, next)
  };
  ```

## 0.2.3

### Patch Changes

- [#134](https://github.com/web-fragments/web-fragments/pull/134) [`fe32b14`](https://github.com/web-fragments/web-fragments/commit/fe32b1420fca443e968d6d9c46381193d5887ba2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): correctly support window.visualViewport

  We need to read it from the main window.

- Updated dependencies [[`fe32b14`](https://github.com/web-fragments/web-fragments/commit/fe32b1420fca443e968d6d9c46381193d5887ba2)]:
  - reframed@0.1.4

## 0.2.2

### Patch Changes

- [#129](https://github.com/web-fragments/web-fragments/pull/129) [`66cf24d`](https://github.com/web-fragments/web-fragments/commit/66cf24d769fa0000bc0e8c1b8672b3228a552af3) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): correctly execute external scripts (`<script src="...">`)

  Previously we accidentally treated them as inline scripts that haven't been fully parsed and appended, which caused double execution of these scripts.

  This issue prevented Analog from bootstrapping correctly in reframed context.

- [#127](https://github.com/web-fragments/web-fragments/pull/127) [`2b53c14`](https://github.com/web-fragments/web-fragments/commit/2b53c14bc92e53427417cdf0c535ee12267458c2) Thanks [@IgorMinar](https://github.com/IgorMinar)! - Correctly support MutationObserver and ResizeObserver within fragments.

  Previously we didn't patch these, and since they were asked to observe DOM from the main frame
  the observers didn't work correctly.

- [#128](https://github.com/web-fragments/web-fragments/pull/128) [`5f26b87`](https://github.com/web-fragments/web-fragments/commit/5f26b8700fff3dd5db0bbdd97628ec66904f8f43) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): document.activeElement should always point to shadowRoot.activeElement

  Previously before we used shadowRoot in web fragments the active element in the fragment targeted main document's active element.
  But now that we require the use of shadowRoot, we must use shadowRoot.activeElement instead because otherwise activeElement is set to the element that owns the fragment's shadowroot.
  This issue caused the code in fragment to escape the shadowroot, which results in weird bugs.

- [#130](https://github.com/web-fragments/web-fragments/pull/130) [`142b8ed`](https://github.com/web-fragments/web-fragments/commit/142b8edd8245511c7caea14043829a2f70b6ceb1) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): node.ownerDocument should return fragment Document

  Any node within the fragment's shadowRoot should consider its ownerDocument to be the monkey patched Document from the reframed iframe.

  If we don't patch this, it's too easy for code to escape the shadowRoot boundary when traversing the DOM.

- [#130](https://github.com/web-fragments/web-fragments/pull/130) [`7654040`](https://github.com/web-fragments/web-fragments/commit/76540407fe88e3c1dab1d69b81626f79af1a1059) Thanks [@IgorMinar](https://github.com/IgorMinar)! - fix(reframed): node.getRootNode() should return fragment's Document

  This is to ensure consistent behavior with the real DOM.

- Updated dependencies [[`66cf24d`](https://github.com/web-fragments/web-fragments/commit/66cf24d769fa0000bc0e8c1b8672b3228a552af3), [`2b53c14`](https://github.com/web-fragments/web-fragments/commit/2b53c14bc92e53427417cdf0c535ee12267458c2), [`5f26b87`](https://github.com/web-fragments/web-fragments/commit/5f26b8700fff3dd5db0bbdd97628ec66904f8f43), [`142b8ed`](https://github.com/web-fragments/web-fragments/commit/142b8edd8245511c7caea14043829a2f70b6ceb1), [`7654040`](https://github.com/web-fragments/web-fragments/commit/76540407fe88e3c1dab1d69b81626f79af1a1059)]:
  - reframed@0.1.3

## 0.2.1

### Patch Changes

- [#109](https://github.com/web-fragments/web-fragments/pull/109) [`aa48cb3`](https://github.com/web-fragments/web-fragments/commit/aa48cb30ca934197995d843d937ca66b12e80f95) Thanks [@1000hz](https://github.com/1000hz)! - [gateway] TypeScript no longer throws an error if the deprecated `upstream` property is missing.

## 0.2.0

### Minor Changes

- [#94](https://github.com/web-fragments/web-fragments/pull/94) [`139a6d0`](https://github.com/web-fragments/web-fragments/commit/139a6d0be7785553385864e2ef67cd62a62eba17) Thanks [@anfibiacreativa](https://github.com/anfibiacreativa) and [@IgorMinar](https://github.com/IgorMinar)! - [gateway] BREAKING CHANGE: Fragment registration `FragmentConfig` property `upstream` renamed to `endpoint`.

### Patch Changes

- [#104](https://github.com/web-fragments/web-fragments/pull/104) [`99e7fc2`](https://github.com/web-fragments/web-fragments/commit/99e7fc2d91f7f9b954390f28824667fccbdaf5ce) Thanks [@1000hz](https://github.com/1000hz)! - Cloudflare Pages fragment gateway middleware now streams fragment content from upstream

## 0.1.1

### Patch Changes

- db7c26c: Fixed issue with `additionalHeaders` not being included on soft-navigations to a fragment

## 0.1.0

### Minor Changes

- 982c4f5: [gateway] BREAKING CHANGE: Cloudflare Pages `getMiddleware()` function's second parameter is now an `options` object rather than a single `mode: string`.
- 982c4f5: [gateway] Cloudflare Pages `getMiddleware()` now accepts an `additionalHeaders` option that allows you to include additional headers in the request to the upstream fragment's endpoint.

### Patch Changes

- 41b0f59: [elements] Fixed error during piercing when a fragment contained CSS using the `@import` directive. Fixes [#78](https://github.com/web-fragments/web-fragments/issues/78)
- Updated dependencies [332c98b]
  - reframed@0.1.2

## 0.0.16

### Patch Changes

- 2a2a9a7: Allow an optional property "forwardFragmentHeaders" when registering a fragment in the gateway. When set, forward the specified response headers from the fragment response to the gateway response.

## 0.0.15

### Patch Changes

- Updated dependencies [57365d1]
- Updated dependencies [113ce80]
- Updated dependencies [1a83fca]
- Updated dependencies [5107b6b]
  - reframed@0.1.1

## 0.0.14

### Patch Changes

- 71dfac2: Add fragment-id attribute to fragment-host in order to properly pierce into the fragment-outlet
- 07e8618: [gateway] The `cloudflare-pages` middleware now includes the `fragment-id` on the `<fragment-host>` when server-rendering a fragment
- 07e8618: [elements] `<fragment-host>`s now only pierce into `<fragment-outlet>`s that have a matching `fragment-id`
- 71dfac2: Insert CSS rule in reverse order when constructing a stylesheet during piercing in order to retain CSS specificity
- 07e8618: [elements] `A <fragment-outlet>` now gets pierced by only one `<fragment-host>`
- Updated dependencies [14a68ea]
- Updated dependencies [699b108]
  - reframed@0.1.0

## 0.0.13

### Patch Changes

- Updated dependencies [e128ab9]
- Updated dependencies [e128ab9]
- Updated dependencies [4db9bf4]
- Updated dependencies [4db9bf4]
  - reframed@0.0.13

## 0.0.12

### Patch Changes

- 4f8e5c6: feat(web-fragments) Revert fix for style leakage from inherited css properties"
- 96b66ec: feat: Add a header to signal when fragments are running in embedded mode
- Updated dependencies [7a8f79a]
- Updated dependencies [55ed23e]
- Updated dependencies [7a8f79a]
- Updated dependencies [96b66ec]
  - reframed@0.0.12

## 0.0.11

### Patch Changes

- 39e0f01: Focus and selection state is now preserved when piercing a <fragment-host> into a <fragment-outlet>.
- a19c318: The `<fragment-host>` element is no longer responsible for cleaning up global `reframed` side-effects in its `disconnectedCallback`. These are now cleaned up by `reframed` itself.
- eeb6667: feat: Prevent styling leakage from inherited css properties
- Updated dependencies [a19c318]
- Updated dependencies [a19c318]
- Updated dependencies [9511b7b]
  - reframed@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [8d7d522]
  - reframed@0.0.10

## 0.0.9

### Patch Changes

- 05f3fc0: patch main window history to dispatch popstate events for reframed iframes to trigger UI updates. These patches are reverted when the iframe is destroyed
- b74969b: fix: remove unnecessary `qinit` dispatching from `fragment-outlet`
- Updated dependencies [45df910]
- Updated dependencies [af60115]
- Updated dependencies [05f3fc0]
- Updated dependencies [af0e8b2]
  - reframed@0.0.9

## 0.0.8

### Patch Changes

- 91db623: refactor: define cloudflare-pages specific middleware entrypoint instead of exposing `getPagesMiddleware`
- f4bdda0: Add support for overriding response in onSSRFetchError
- 132d6ce: Prevented the FOUC when piercing into fragment-outlet
- 469a67f: Fix global event listeners added by monkeyPatchIframeDocument() not being cleaned up on iframe removal
- Updated dependencies [469a67f]
  - reframed@0.0.8

## 0.0.7

### Patch Changes

- Updated dependencies [de47957]
  - reframed@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [1ca6280]
  - reframed@0.0.6
