---
'web-fragments': minor
---

feat(gateway): stay out of compression negotiation, and keep rewritten html compressed on Node.js

The gateway no longer decides which encodings a host and its fragments use. This replaces the encoding fixes of the earlier entries in this release with one design:

- **Every runtime:** the gateway passes the client's `Accept-Encoding` on as is, and `web-fragments/gateway` no longer decodes responses or drops their encoding headers. On Cloudflare Workers the runtime decodes and re-encodes, as before.
- **Node.js, responses the gateway doesn't change** (assets, a fragment's `fetch()` requests, pages without a pierced fragment): they reach the client byte for byte, in any encoding, `br` and `zstd` included. Before, `getNodeMiddleware()` asked URL endpoints for `gzip, deflate, br` only, and served what came back uncompressed. URL endpoints are now requested with `node:http` instead of `fetch()`, which can't be told not to decode.
- **Node.js, html the gateway rewrites** (pierced pages, soft navigations): the gateway asks only for encodings it can decode (`gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15+), decodes the html, rewrites it, and sends it in the encoding it arrived in, still streaming. Before, such html left the gateway uncompressed. Rewritten responses get `Vary: Accept-Encoding`.

Rewritten html that arrives uncompressed still leaves uncompressed. If compression in front of the gateway should do all the compressing, turn the gateway's part off with the new `reEncodeHtml` option of `getNodeMiddleware()`:

```js
import { getNodeMiddleware } from 'web-fragments/gateway/node';

app.use(compression());
app.use(getNodeMiddleware(gateway, { reEncodeHtml: false }));
```

Other changes you may notice on Node.js:

- An app shell that answers a page the gateway pierces in an encoding it wasn't asked for and that can't be decoded now gets a `502 Bad Gateway` and a logged error, instead of a page without its fragment. A fragment endpoint that does so is handled as a failed endpoint (`onSsrFetchError`).
- A function `endpoint` that returns the response of `fetch()` gets its stale `Content-Encoding` and `Content-Length` headers dropped for `br` and `zstd` too.
- URL endpoints don't go through a proxy that is wired into `fetch()` by hand, such as undici's `setGlobalDispatcher()`. `NODE_USE_ENV_PROXY=1` works as before.

The development-mode workaround that rewrites `Accept-Encoding: zstd` now only runs on workerd, where it is needed.

On runtimes other than Node.js and Cloudflare Workers (Deno, Bun), `getWebMiddleware()` no longer drops the stale encoding headers of a response that `fetch()` decoded. See [Compression](https://web-fragments.dev/documentation/gateway/#compression).
