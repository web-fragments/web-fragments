---
title: 'Getting Started with Web Fragments'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-03-17
---

Getting started with Web Fragments is easy.

## 1. Create a new web fragment

Web fragment is a standalone application built with any web tech stack and deployed anywhere as a regular HTTP endpoint that serves HTML, static assets, and if required by the application, also handles form submissions, data requests, and other kinds of HTTP requests.

Check out a simple example of a fragment at https://party-button.fragments.demos.web-fragments.dev/ and review the [source code on GitHub](https://github.com/web-fragments/party-button-fragment).

Web fragments can be as simple as a button, or as sophisticated as multi-tier full-stack applications, with deeply nested routes and layouts.

## 2. Embed the new fragment into your existing existing application

### a. Install the `web-fragments` package

Install the `web-fragments` package as a dependency to your existing web application.

```bash
$ npm install web-fragments
```

If your fragment gateway runs on Node.js 22, also install [`urlpattern-polyfill`](https://www.npmjs.com/package/urlpattern-polyfill). The gateway matches route patterns with the built-in [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API) API, which Node.js 22 doesn't have, so there it loads the polyfill instead. No code changes are needed. Node.js 24+, Cloudflare Workers, Deno and Bun have `URLPattern` built in and don't need it.

```bash
$ npm install urlpattern-polyfill
```

<!--
Note: Is your existing frontend app not an npm/JavaScript project? You can still use Web Fragments! See advanced usage.
-->

### b. Initialize the client side Web Fragments library

Initialize the web fragments library in the bootstrap client-side code of your existing application:

```js
import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();
```

This code is designed to be minimal, and should be invoked as early as possible during your application bootstrap.
It will initialize the library and register `<web-fragment>` [custom element](https://developer.mozilla.org/en-US/docs/Web/API/CustomElementRegistry).

### c. Replace parts of your existing application with web fragments

Identify a place in your existing application's HTML or templates where you'd like to embed a web fragment, and place `<web-fragment>` element there.

```html
<web-fragment fragment-id="dev.web-fragments.demos.fragments.party-button"></web-fragment>
```

The `fragment-id` attribute uniquely identifies the instance of the fragment in your application.
We'll register this id with the fragment gateway in the next step.
To pick an id for a fragment of your own, see [Naming fragments](/documentation/naming-fragments).

For initial testing you can add the fragment to the root template of your application, or any route of your choosing.
In either case ensure that the routable location of the web fragment in the application matches the `routes.navigations` configuration in the `FragmentGateway` below.

### d. Register your fragment with the fragment gateway

Web fragments rely on a thin middleware - the fragment gateway — to route all requests from the browser to the right destination.
This enables us to reap the performance and maintenance benefits of operating the user-facing micro-frontend application on a single origin, governed by the [same origin policy](https://web.dev/articles/same-origin-policy).

For the gateway to understand how to route your web fragment's requests, the fragment needs to be registered.

```js
import { FragmentGateway } from 'web-fragments/gateway';

// initialize the gateway
const myGateway = new FragmentGateway();

// register our fragment
myGateway.registerFragment({
	// a unique ID of the fragment. The gateway routes everything under /__wf/<fragmentId>/ to the fragment, and this
	// fragment serves its assets there, so the ID has to be the name of that directory:
	fragmentId: 'dev.web-fragments.demos.fragments.party-button',
	piercingClassNames: [],
	endpoint: 'https://party-button.fragments.demos.web-fragments.dev',
	routes: {
		// routable url in the final application where this fragment will be initialized (adjust as needed per step 2c):
		navigations: ['/'],
	},
});
```

<!--
Apart from registering the custom elements, `fragments` must be registered in the [fragment gateway](./gateway). In order to do so, the gateway must be imported to the server application.

A detailed guide can be found in the [fragment gateway](./gateway) section.
-->

### e. Install fragment gateway as a middleware of your existing application

The final configuration step of is to add the fragment gateway as a middleware to your application.

If your existing application already has a middleware infrastructure, or it is deployed to a platform that natively supports middleware (for example Cloudflare, Netlify, or Vercel), then adding the fragment middleware is just a few lines of code.

For Web ([Fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API)) based middleware systems obtain a Web compatible middleware function and integrate it into your application:

```js
import { getWebMiddleware } from 'web-fragments/gateway';

const middleware = getWebMiddleware(myGateway);

// For a pierced page, the middleware calls next() with the request to send to the app shell, so use that request:
// middleware(request, (shellRequest = request) => fetch(shellRequest));
//
// Now follow a platform / router specific guide:
//
// - Cloudflare Pages: https://developers.cloudflare.com/pages/functions/middleware/
// - Netlify and Vercel: see below
// - Hono: https://hono.dev/docs/guides/middleware
```

See also: [Cloudflare Workers example](https://github.com/web-fragments/web-fragments/blob/main/samples/pierced-react/worker/index.ts)

#### Netlify Edge Functions

On Netlify, pass the app shell request to [`context.next()`](https://docs.netlify.com/build/edge-functions/api/#nextrequest-options).
Use the middleware from above in your Edge Function:

```js
export default function (request, context) {
	return middleware(request, (shellRequest = request) => context.next(shellRequest));
}

export const config = { path: '/*' };
```

The [Netlify sample](https://github.com/web-fragments/web-fragments/tree/main/samples/netlify) shows how to bundle the gateway with Vite to include the HTML rewriter's WebAssembly and pierce a React Router fragment into a static page.

#### Vercel

In [Routing Middleware](https://vercel.com/docs/routing-middleware), `next()` tells Vercel to go on, but it doesn't return the page.
To pierce a fragment into a page, the gateway needs the page's html, so fetch it from your own deployment.
Mark that request with a header, so that your middleware lets it through:

```js
// middleware.js
import { next } from '@vercel/functions';

// myGateway and middleware from above

export default function (request) {
	// the gateway's own request for the app shell
	if (request.headers.has('x-app-shell')) return next();

	return middleware(request, (shellRequest) => (shellRequest ? fetchAppShell(shellRequest) : next()));
}

function fetchAppShell(request) {
	const headers = new Headers(request.headers);
	headers.set('x-app-shell', '1');
	return fetch(new Request(request, { headers }), { redirect: 'manual' });
}

// leave out the assets of your app shell, which don't need the gateway
export const config = { matcher: '/((?!assets/).*)' };
```

If you return `next()` for the app shell too, the page is served without its fragment, and nothing reports an error.

##### Routing Middleware or a Vercel Function?

Vercel can run the gateway in two places. Use Routing Middleware unless your fragments keep responses open for a long time.

|                                | Routing Middleware                                                            | Vercel Function                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway middleware             | `getWebMiddleware()`                                                          | `getNodeMiddleware()`                                                                                                                                                         |
| Where it runs                  | Near the visitor: Vercel deploys it to all regions (fewer on the Hobby plan)  | In one region, unless you [configure more](https://vercel.com/docs/functions/configuring-functions/region)                                                                    |
| Vercel's CDN cache             | Runs before the cache, so it runs for every request that its `matcher` allows | Runs after the cache, so a cached response doesn't reach it                                                                                                                   |
| When a visitor leaves mid-page | The fragment server keeps sending until its response is done                  | The gateway can stop the fragment server, if you turn on [`supportsCancellation`](https://vercel.com/docs/functions/functions-api-reference#cancel-requests) in `vercel.json` |

Both stream equally well. The last row matters when a fragment keeps a response open for long, for example for server-sent events or an AI answer: a Function can stop that work when nobody is reading it anymore.

Vercel describes the whole path of a request in [How requests flow through Vercel](https://vercel.com/docs/fundamentals/infrastructure) and [Routing](https://vercel.com/docs/routing#routing-order).

#### Node.js

For Node.js-based middleware systems like `express` or `connect` obtain a Node-compatible middleware function and integrate it into

```js
import { getNodeMiddleware } from 'web-fragments/gateway/node';

const app = express();

app.use(getNodeMiddleware(myGateway));
```

See also: [express example](https://github.com/web-fragments/web-fragments/blob/main/samples/node-servers/app/server/src/express.ts) or [connect example](https://github.com/web-fragments/web-fragments/blob/main/samples/node-servers/app/server/src/connect.ts)

#### See why a fragment fails to load

By default, visitors see only a generic message when a fragment fails to load. To see the details on the page while you develop your application, turn on [development mode](/documentation/gateway#development-mode):

```js
getWebMiddleware(myGateway, { mode: 'development' });
```

#### Can't run middleware?

If your host can't run middleware, for example a static host, you can put a proxy in front of it, or run the gateway in a Service Worker with the same `getWebMiddleware()` and move to middleware later. Edge or server middleware remains the preferred production setup: see [Deploying the gateway](/documentation/deployment) to choose an option.

### f. Build and deploy

Now build and deploy your existing application with the web fragment enhancements.

## 3. Enjoy

Once your application is deployed, you can navigate to the route on which the fragment was configured and you should see it embedded in your application, and fully functional.

Pressing the button shoots confetti throughout the entire viewport.
Interestingly, this special effect happens via [`canvas-confetti`](https://www.npmjs.com/package/canvas-confetti) a small but sophisticated npm library that uses web workers and offscreen canvas to create the effect.

This library, as well as the party-button application that uses it, run in a "virtualized" environment provided by Web Fragments, just like a native application runs in a Docker container, and is unaware of your existing application in which it was loaded, yet it has full access to the viewport, navigation, history, and more for full expressiveness.

### Explore the fragment using your browser's dev tools.

You can verify that the web fragment's DOM is part of the main document of your existing application, yet it is encapsulated within a [shadow root](https://developer.mozilla.org/en-US/docs/Web/API/ShadowRoot), preventing styles collisions between your application's own and the fragment's styles.

You can also observe that a new JavaScript context called `wf:dev.web-fragments.demos.fragments.party-button` has been automatically created for the fragment.

This context is backed by the [reframed iframe](/documentation/glossary#reframed-iframe), a hidden iframe added to the main document, where all the scripts are loaded and execute.
Notice that if you delete the `<web-fragment fragment-id="dev.web-fragments.demos.fragments.party-button">` element from the document, the `wf:dev.web-fragments.demos.fragments.party-button` context will be removed as well, and with it, all the memory, JavaScript handlers, and scheduled tasks will be released! 🚀

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
