---
'web-fragments': patch
---

fix(gateway): pass the body of responses to a fragment's own `fetch()` requests through unchanged

`getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` rewrote `<html>`, `<head>` and `<body>` into `<wf-html>`, `<wf-head>` and `<wf-body>` in every response to a fragment's `fetch()`, `XMLHttpRequest` or `EventSource` request, whatever its `Content-Type`. JSON or Server-Sent Events that contained such tags came back changed. The body of these responses now comes back as the fragment endpoint sent it, html included:

```js
// in the fragment: the endpoint answers {"html":"<html><body>x</body></html>"}
const { html } = await (await fetch('/_fragment/products/api/data')).json();
// before: '<wf-html><wf-body>x</wf-body></wf-html>', now: '<html><body>x</body></html>'
```

Only the soft navigations of `<web-fragment>`, which send `X-Fragment-Mode: embedded`, are still rewritten.

The headers of these responses are handled like those of a fragment's assets, with these changes:

- Data and soft navigation responses carry `Vary: Sec-Fetch-Dest, X-Fragment-Mode, X-Web-Fragment-Id` (before: `Vary: Sec-Fetch-Dest`), so that the browser's HTTP cache doesn't serve a data response to a soft navigation of the same URL, or the reverse, or a response of one fragment to a request that names another fragment of the same route in its `X-Web-Fragment-Id` header.
- A fetcher (function) `endpoint` gets the client's `Accept-Encoding`, instead of `gzip, deflate` only, and a response it returns still encoded is passed through encoded, with its `Content-Encoding`. In development mode on a runtime that re-encodes response bodies, such as Miniflare, a `gzip` or `br` response gets `Content-Encoding: identity`, as assets already did.
- As before, with a URL `endpoint` the gateway's own `fetch()` decodes the body, so the response comes back without `Content-Encoding` and `Content-Length`, with a weak `ETag`, and with `X-Web-Fragment-Id` added.
