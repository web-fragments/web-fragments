---
'web-fragments': patch
---

fix(gateway): decode a fetcher's compressed html for soft navigations too, and handle bodies the gateway can't decode

This extends the decoding of still-encoded fetcher (function) `endpoint` html that is used for piercing:

- Soft navigations: the gateway decodes `gzip` and `deflate` html before adding the `wf-html`/`wf-head`/`wf-body`
  prefixes, and sends it without the stale `Content-Encoding` and `Content-Length` headers (weakening a strong
  `ETag`). Before, the compressed bytes reached the client unprefixed, so the DOM dropped the fragment's
  `<html>`/`<head>`/`<body>`, or the html rewriter corrupted them. As for piercing, the gateway asks a fetcher only
  for `Accept-Encoding: gzip, deflate` for soft navigations.
- A fetcher that wraps `fetch()` returns html that is already decoded but still labelled `Content-Encoding: gzip`.
  For soft navigations the gateway now drops those stale headers, so the client no longer fails to decode it.
- Stacked codings, such as `Content-Encoding: gzip, deflate`, are decoded too.
- An encoded `onSsrFetchError` response is decoded before piercing, as the fragment response is.
- The gateway never runs its html rewrites over bytes it couldn't decode. When piercing, html in a coding it can't
  decode (such as `br` or `zstd`) or a malformed encoded body serves the fragment fetch error (`onSsrFetchError`)
  instead of garbage. Soft navigations pass such html through untouched, so the client can still decode it.
