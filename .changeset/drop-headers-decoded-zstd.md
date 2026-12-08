---
'web-fragments': patch
---

fix(gateway): drop the encoding headers of a zstd response that fetch() already decoded

A URL endpoint that sends `zstd` without being asked to gets its body decoded by `fetch()` on Node.js 24 (undici 7),
but the gateway forwarded it with `content-encoding: zstd` still attached, so clients failed to decode it. The gateway
now checks whether the body starts with a zstd frame: a body that does keeps its headers (Node.js 22 passes zstd through
still encoded), a decoded one loses `content-encoding` and `content-length`, as for the other codings.
