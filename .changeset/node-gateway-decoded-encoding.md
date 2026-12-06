---
'web-fragments': patch
---

fix(gateway): drop stale `Content-Encoding` and `Content-Length` headers from decoded fragment responses

`fetch()` decodes compressed fragment responses but keeps the headers of the compressed payload. Outside of workerd, which re-encodes outgoing bodies, the gateway forwarded those headers as is, so Node.js hosts (`getNodeMiddleware`) served truncated assets in development mode and a decoded body labelled as `gzip`/`br` in production mode. The gateway now drops both headers from decoded responses on runtimes that don't re-encode.
