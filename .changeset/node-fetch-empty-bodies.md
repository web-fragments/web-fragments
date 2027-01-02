---
'web-fragments': patch
---

fix(gateway): don't lose the html of a fragment or the app shell on Node.js

A pierced page was sometimes served with an empty fragment, or without its app shell, and nothing was logged. On Node.js, `fetch()` cancels a response body when the response is garbage collected, which could happen while the gateway waited for the other part of the page. This affected `getWebMiddleware()` from `web-fragments/gateway` on Node.js, for example in Vercel Routing Middleware, and `getNodeMiddleware()` from `web-fragments/gateway/node` with an `endpoint` function that calls `fetch()`:

```js
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	// ...
	endpoint: (request) => fetch(request), // its html is now always complete
});
```
