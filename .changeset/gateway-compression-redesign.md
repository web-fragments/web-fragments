---
'web-fragments': minor
---

feat(gateway): stay out of compression negotiation, and keep rewritten html compressed on Node.js

The gateway no longer decides which encodings a host and its fragments use, and compressed fragment responses now work on Node.js. One design replaces the fixes for compressed responses in #318, #326, #328, #335 and #420. Thank you @anfibiacreativa, @MikeFTV, @ofri-peretz and @nemanjamijonic: your fixes and their tests found the cases this design covers. 🙏

- **Every runtime:** the gateway passes the client's `Accept-Encoding` on as is, and `web-fragments/gateway` no longer decodes responses. On Cloudflare Workers the runtime decodes, as before. On Netlify Edge Functions the gateway still drops the encoding headers of a response that `fetch()` decoded.
- **Cloudflare Workers, html the gateway rewrites** (pierced pages, soft navigations) now streams when it arrives compressed. Before, it was held back until the end. It leaves the Worker without a `Content-Encoding`, and Cloudflare compresses it on its way to the client, unless it has `Cache-Control: no-transform`.
- **Node.js, responses the gateway doesn't change** (assets, a fragment's `fetch()` requests, pages without a pierced fragment): they reach the client byte for byte, in any encoding, `br` and `zstd` included. Before, Node.js hosts could serve them with the `Content-Encoding` and `Content-Length` of a payload that `fetch()` had already decoded, so clients failed to read them or cut them short. URL endpoints are now requested with `node:http` instead of `fetch()`, which can't be told not to decode.
- **Node.js, html the gateway rewrites** (pierced pages, soft navigations): the gateway asks only for encodings it can decode (`gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15+), decodes the html, rewrites it, and sends it in the encoding it arrived in, still streaming. Before, html that a function `endpoint` returned still compressed was pierced as garbage. Rewritten responses get `Vary: Accept-Encoding`.

Rewritten html that arrives uncompressed still leaves uncompressed. If compression in front of the gateway should do all the compressing, turn the gateway's part off with the new `reEncodeHtml` option of `getNodeMiddleware()`:

```js
import { getNodeMiddleware } from 'web-fragments/gateway/node';

app.use(compression());
app.use(getNodeMiddleware(gateway, { reEncodeHtml: false }));
```

Other changes you may notice on Node.js:

- An app shell that answers a page the gateway pierces in an encoding it wasn't asked for and that can't be decoded now gets a `502 Bad Gateway` and a logged error, instead of a page without its fragment. A fragment endpoint that does so is handled as a failed endpoint (`onSsrFetchError`).
- A function `endpoint` that returns the response of `fetch()` gets the stale `Content-Encoding` and `Content-Length` headers of the payload `fetch()` decoded dropped. A function that builds a new response from a decoded `br` response has to drop them itself, see [Compression](https://web-fragments.dev/documentation/gateway/#compression).
- Settings that apply to `fetch()` only, such as undici's `setGlobalDispatcher()` or a mocked `fetch()`, no longer apply to URL endpoints. `NODE_USE_ENV_PROXY=1` and `NODE_EXTRA_CA_CERTS` work as before. If you need such a setting, use a function `endpoint`:

  ```js
  // before
  setGlobalDispatcher(new Agent({ connect: { ca: myCompanyCa } }));
  gateway.registerFragment({ fragmentId: 'cart', endpoint: 'https://cart.internal' /* ... */ });

  // after
  gateway.registerFragment({
  	fragmentId: 'cart',
  	endpoint: (request) => {
  		const { pathname, search } = new URL(request.url);
  		return fetch(new Request(new URL(pathname + search, 'https://cart.internal'), request));
  	},
  	// ...
  });
  ```

- URL endpoints no longer get the headers that `fetch()` adds by itself: `accept: */*`, `accept-language: *`, `sec-fetch-mode: cors` and `user-agent: node`.
- A client that sends no `Accept-Encoding` gets rewritten html uncompressed.
- When a client disconnects, the gateway aborts its request to the fragment endpoint.
- A fragment that can't be fetched is logged with its id, the request and the reason.
- An app shell's repeated `Set-Cookie` headers stay separate on pierced pages.

In development mode on Cloudflare Workers, the gateway no longer sets `Content-Encoding: identity` on compressed fragment assets and data responses. That worked around Wrangler and the Cloudflare Vite plugin holding back compressed responses ([workers-sdk#6577](https://github.com/cloudflare/workers-sdk/issues/6577), [#8004](https://github.com/cloudflare/workers-sdk/issues/8004)), which is fixed in wrangler 4.176.2, miniflare 5.20261217.1 and @cloudflare/vite-plugin 2.2.2. Upgrade to them to keep streamed fragment responses streaming in `wrangler dev`; with older versions they still work, but arrive only once they end.

Also in development mode, the gateway no longer rewrites `Accept-Encoding: zstd` to `gzip, br` on fragment requests. That workaround for [workers-sdk#9522](https://github.com/cloudflare/workers-sdk/issues/9522) isn't needed anymore: current Wrangler and the Cloudflare Vite plugin already set every incoming request's `Accept-Encoding` to `br, gzip`, as Cloudflare does in production.

Outside of Netlify Edge Functions, `getWebMiddleware()` no longer drops the stale encoding headers of a response that `fetch()` decoded. It isn't supported on Node.js, where `fetch()` decodes every compressed response but keeps its headers, so clients fail to read what it passes on. On Node.js, use `getNodeMiddleware()`:

```js
// before
import { getWebMiddleware } from 'web-fragments/gateway';
// after, on Node.js
import { getNodeMiddleware } from 'web-fragments/gateway/node';

app.use(getNodeMiddleware(gateway));
```

On Bun, which isn't supported, `getWebMiddleware()` passes such responses on in the same way. See [Compression](https://web-fragments.dev/documentation/gateway/#compression).
