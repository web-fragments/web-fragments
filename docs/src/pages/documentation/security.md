---
title: 'Web Fragments Security Model'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-10
---

Web Fragments keeps independently built and deployed apps from colliding when they run on one page. It isolates a fragment's JavaScript globals, module registry and framework instance from the host app and from other fragments. **It is not a security sandbox.** A fragment runs with the same privileges as your app shell, so register only fragments whose code you would also be willing to ship in the app shell itself. A sandbox for third-party fragments is tracked in [#257](https://github.com/web-fragments/web-fragments/issues/257).

## What a fragment can do in the browser

A fragment's JavaScript runs in a hidden iframe on your app's origin, and its DOM lives in a shadow root in your page (see [Reframing](/documentation/reframing)). The iframe has no `sandbox` attribute, and it's on the same origin as your app, so fragment code can:

- read and write your app's cookies (except `HttpOnly` ones), `localStorage`, `sessionStorage`, IndexedDB and Cache Storage;
- reach the host page and other fragments through `window.parent`, `window.top` and the DOM;
- make credentialed requests to your app's origin, such as your APIs.

## What a fragment endpoint receives

The gateway forwards every request that matches a fragment's `routePatterns` to that fragment's `endpoint`, with the request headers the browser sent, **including `Cookie` and `Authorization`**. This applies to hard navigations (when the fragment is pierced into the app shell), soft navigations, and the fragment's asset and data requests. Registering a fragment therefore shares your users' session with its endpoint.

The fragment's HTML is then served as part of your pages, from your origin.

## Recommendations

- Register only fragments that are built and run by teams you would trust with your users' session.
- Treat a fragment endpoint on another domain as part of your app: it needs the same security review, patching and access control.
- If a fragment doesn't need the user's credentials, don't forward them. `endpoint` also accepts a fetch function, which can drop the headers before the request leaves the gateway:

  ```js
  gateway.registerFragment({
  	fragmentId: 'weather',
  	routePatterns: ['/_fragment/weather/:_*', '/weather/:_*'],
  	endpoint: (request) => {
  		const { pathname, search } = new URL(request.url);
  		const proxied = new Request(`https://weather.example.com${pathname}${search}`, request);
  		proxied.headers.delete('cookie');
  		proxied.headers.delete('authorization');
  		return fetch(proxied);
  	},
  });
  ```

  This keeps credentials away from the endpoint, but not from the fragment's code in the browser, which still runs on your origin.

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/Jefftopia">Jefftopia</a></li>
</ul>
