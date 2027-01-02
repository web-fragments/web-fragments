---
'web-fragments': patch
---

fix(gateway): send `Vary: Sec-Fetch-Dest` with the assets of a fragment

`getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` now add `Vary: Sec-Fetch-Dest` to responses for a fragment's assets, such as images, scripts and styles, as they already did for pages, data requests and soft navigations. A navigation to the same URL gets the app shell, so the browser's HTTP cache has to keep the two apart.

```http
GET /__wf/com.example.products/logo.svg
Sec-Fetch-Dest: image

HTTP/1.1 200 OK
Cache-Control: public, max-age=3600
Vary: Sec-Fetch-Dest
```

A `Vary` header that the fragment endpoint sends is kept. A cache that honors `Vary` may store an asset once for each way it's loaded, for example with `<img>` and with `fetch()`.
