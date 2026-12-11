---
'web-fragments': patch
---

fix(gateway): don't let browsers revalidate a pierced page with the app shell's `ETag`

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
