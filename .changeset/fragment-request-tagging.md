---
'web-fragments': minor
---

feat(elements): tag a fragment's same-origin `fetch()` and `XMLHttpRequest` calls with `X-Web-Fragment-Id`

`<web-fragment>` now adds the `X-Web-Fragment-Id` header, set to its `fragment-id`, to the same-origin `fetch()` and `XMLHttpRequest` calls that the fragment's code makes, as it already did for the requests it makes for the fragment's html. When the route patterns of several fragments registered with `web-fragments/gateway` match one of these calls, the gateway now serves it from the fragment that made it, instead of from the first one registered.

Cross-origin calls are left untouched, so they don't trigger a CORS preflight request. On a same-origin call, a value of `X-Web-Fragment-Id` that the fragment's code set itself is replaced with the fragment's id.

```js
// inside the fragment "com.example.cart"
await fetch('/api/cart'); // sent with X-Web-Fragment-Id: com.example.cart
await fetch('https://api.stripe.com/v1/...'); // cross-origin: no header, no preflight
```

A same-origin call that the server redirects to another origin, such as a file download from a storage service, makes the browser send a CORS preflight request to that origin because of the header. If that origin rejects it, `<web-fragment>` sends a `GET` or `HEAD` `fetch()` call again once without the header, so it keeps working as before. An `XMLHttpRequest` call, or a call with another method, that is redirected this way needs the other origin to allow the `X-Web-Fragment-Id` header in its CORS configuration.

Fragment endpoints receive the extra request header. An endpoint on another origin that browsers fetch directly must allow it in its CORS configuration (`Access-Control-Allow-Headers`). `X-Web-Fragment-Id` is a routing hint, not authentication: any client can send it, so endpoints must not trust it to identify the caller.
