---
'web-fragments': minor
---

fix(gateway): serve a fragment's nested iframes from the fragment endpoint instead of a blank page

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
