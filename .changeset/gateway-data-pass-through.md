---
'web-fragments': patch
---

fix(gateway): pass responses to a fragment's own `fetch()` requests through unchanged

`getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` rewrote `<html>`, `<head>` and `<body>` into `<wf-html>`, `<wf-head>` and `<wf-body>` in every response to a fragment's `fetch()`, `XMLHttpRequest` or `EventSource` request, whatever its `Content-Type`. JSON or Server-Sent Events that contained such tags came back changed. These responses now come back exactly as the fragment endpoint sent them, html included:

```js
// in the fragment: the endpoint answers {"html":"<html><body>x</body></html>"}
const { html } = await (await fetch('/_fragment/products/api/data')).json();
// before: '<wf-html><wf-body>x</wf-body></wf-html>', now: '<html><body>x</body></html>'
```

Only the soft navigations of `<web-fragment>`, which send `X-Fragment-Mode: embedded`, are still rewritten. As a data request and a soft navigation to the same URL now get different responses, both carry `Vary: Sec-Fetch-Dest, X-Fragment-Mode`, so that the browser's HTTP cache doesn't serve one for the other.

A fetcher (function) `endpoint` now also gets the client's `Accept-Encoding` for these requests, as it does for assets, instead of `gzip, deflate` only, and an encoded response is passed through without being decoded.
