---
title: 'Gateway'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-03-19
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

## Requirements and conventions

A typical fragment has two kinds of url patterns which you need to configure in `routePatterns` of a web fragment configuration:

- The routable url pattern — navigating to a url matching this pattern with the browser should invoke a fragment
- The asset url pattern — a pattern which uniquely identifies static assets of a fragment belonging to a particular fragment. We recommend using `/_fragment/<fragment-id>/` prefix to ensure uniqueness.

### How requests are matched to fragments

The gateway serves a request from the first registered fragment whose `routePatterns` match the request's path and search params. A request that matches no fragment is served by the app shell.

When the patterns of several fragments match, a request can pick one of them by naming it in the `X-Web-Fragment-Id` header. `<web-fragment>` sends its `fragment-id` in this header with the soft navigation requests it makes. If the header names none of the matching fragments, the gateway serves the request from the first one registered and logs a warning, since the request may be served by the wrong fragment. To fix it, make the route patterns of these fragments not overlap.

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
