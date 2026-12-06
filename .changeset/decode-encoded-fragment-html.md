---
'web-fragments': patch
---

fix(gateway): decode a still-encoded fetcher response before piercing it

A fetcher (function) `endpoint` may return HTML that is still `gzip` or `deflate` encoded, e.g. an app with
compression middleware. The gateway rewrote the compressed bytes when piercing the fragment into the app shell, so
the pierced fragment was garbage. It now decodes such a body first, using `DecompressionStream`.

- When piercing, the gateway asks a fetcher only for `Accept-Encoding: gzip, deflate`, instead of passing on the
  browser's `br` and `zstd`, which it can't decode (Cloudflare Workers excepted, where the runtime handles encoding).
- The body is only decoded when it starts with the signature of its declared coding (the gzip magic number, or a
  valid zlib header for `deflate`). A fetcher that wraps `fetch()` returns a decoded body that still carries
  `Content-Encoding`, and that body is left as is.
- A `br` body (and a raw `deflate` body without a zlib header) is not decoded.
- Soft navigation responses are unchanged: the compressed bytes are still passed through together with their
  `Content-Encoding`.
