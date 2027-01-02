---
'web-fragments': patch
---

fix(gateway): answer range and `HEAD` requests for compressed files correctly on Netlify and Vercel

With `getWebMiddleware()` from `web-fragments/gateway` on Deno and Node.js, for example in Netlify Edge Functions and Vercel Routing Middleware:

- A range request for a file that the fragment server compresses failed on Deno, and had an empty body on Node.js. The gateway now asks the fragment server for a range of the uncompressed file:

  ```http
  GET /__wf/com.example.cart/intro.mp4
  Range: bytes=0-1023
  Accept-Encoding: identity
  ```

- The response to a `HEAD` request no longer has the `Content-Encoding` and `Content-Length` of the compressed file, because the response to a `GET` request doesn't have them either.
