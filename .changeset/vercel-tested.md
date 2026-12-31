---
'web-fragments': patch
---

docs(gateway): support Vercel, as Routing Middleware and in Vercel Functions

`getWebMiddleware()` from `web-fragments/gateway` is now tested in Vercel Routing Middleware, and `getNodeMiddleware()` from `web-fragments/gateway/node` in Vercel Functions. In Routing Middleware, `next()` doesn't return the page, so fetch the app shell for the gateway:

```js
export default function (request) {
	if (request.headers.has('x-app-shell')) return next();

	return middleware(request, (shellRequest) => (shellRequest ? fetchAppShell(shellRequest) : next()));
}
```

See the Vercel section in [Getting started](https://web-fragments.dev/documentation/getting-started/#vercel) for the complete example.
