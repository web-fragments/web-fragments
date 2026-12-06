---
'web-fragments': patch
---

fix(gateway): drop stale `Content-Encoding` and `Content-Length` headers from decoded fragment responses

`fetch()` decodes compressed fragment responses but keeps the headers of the compressed payload. Outside of workerd, which re-encodes outgoing bodies, the gateway forwarded those headers as is, so Node.js hosts (`getNodeMiddleware`) served truncated assets in development mode and a decoded body labelled as `gzip`/`br` in production mode.

- For URL `endpoint`s, the gateway now drops both headers on runtimes that don't re-encode, and weakens a strong `ETag`, since it described the encoded bytes.
- On those runtimes the gateway asks URL `endpoint`s only for `gzip, deflate, br`, which every supported `fetch()` decodes (Node.js 22 doesn't decode `zstd`). A response in any other coding is passed through with its headers.
- Fetcher (function) `endpoint`s are left untouched: their body may still be encoded, e.g. an app with compression middleware.
- The development-mode miniflare workaround now only applies on workerd. It no longer relabels a still-encoded fetcher body as `identity`.

Node.js hosts now serve these fragment responses uncompressed. Add compression middleware in front of the gateway if you want them compressed.
