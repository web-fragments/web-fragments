---
'web-fragments': patch
---

fix: report a page that contains the same fragment more than once

A fragment can be on a page only once: the gateway and the browser tell fragments apart by their id. A page with two
`<web-fragment>` elements with the same `fragment-id` used to fail in ways that were hard to trace. On Cloudflare
Workers the connection was reset partway through the page. Elsewhere the gateway pierced the fragment's html twice, and
the browser ran two copies of the fragment under one id.

Now only the first element shows the fragment, and the mistake is reported:

- The gateway (`web-fragments/gateway`) pierces the fragment into the first element, and logs an error that names the
  fragment and the page. In development mode it also shows the error inside each extra element.
- In the browser (`web-fragments`), each extra element stays empty, logs the error, and dispatches an `error` event:

  ```js
  fragment.addEventListener('error', (event) => {
  	// Web Fragments: this page contains more than one <web-fragment fragment-id="cart">. …
  	console.log(event.message);
  });
  ```

To show the same fragment twice, register it a second time under another `fragmentId`:

```js
gateway.registerFragment({ fragmentId: 'cart', endpoint, routePatterns: ['/cart/:_*'] });
gateway.registerFragment({ fragmentId: 'mini-cart', endpoint, routePatterns: ['/mini-cart/:_*'] });
```
