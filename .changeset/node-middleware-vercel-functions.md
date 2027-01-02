---
'web-fragments': patch
---

fix(gateway): don't hang in Vercel Functions

With `getNodeMiddleware()` from `web-fragments/gateway/node` in a Vercel Function, every request for a fragment's assets, data or soft navigation crashed the function with `ERR_HTTP_HEADERS_SENT`, and the client waited until it timed out. Only pierced pages worked. The gateway now works with platforms and middleware whose `writeHead()` calls other methods of the response.
