---
'web-fragments': minor
---

feat(gateway): stay out of compression negotiation, and keep rewritten html compressed on Node.js

The gateway no longer decides which encodings a host and its fragments use, and compressed fragment responses now work on Node.js. One design replaces the fixes for compressed responses in #318, #326, #328, #335 and #420. Thank you @anfibiacreativa, @MikeFTV, @ofri-peretz and @nemanjamijonic: your fixes and their tests found the cases this design covers. 🙏

- **Every runtime:** the gateway passes the client's `Accept-Encoding` on as is, and `web-fragments/gateway` no longer decodes responses. On Cloudflare Workers the runtime decodes, as before. On Netlify Edge Functions the gateway still drops the encoding headers of a response that `fetch()` decoded, and asks the app shell and `endpoint` functions for uncompressed html where it's going to rewrite it.
- **Cloudflare Workers, html the gateway rewrites** (pierced pages, soft navigations) now streams when it arrives compressed. Before, it was held back until the end. It leaves the Worker without a `Content-Encoding`, and Cloudflare compresses it on its way to the client, unless it has `Cache-Control: no-transform`.
- **Node.js, responses the gateway doesn't change** (assets, a fragment's `fetch()` requests, pages without a pierced fragment): they reach the client byte for byte, in any encoding, `br` and `zstd` included. Before, Node.js hosts could serve them with the `Content-Encoding` and `Content-Length` of a payload that `fetch()` had already decoded, so clients failed to read them or cut them short. The gateway no longer calls `fetch()`, which can't be told not to decode, but the HTTP client that it is based on, also for `endpoint` functions that return an origin or a `Request`. undici's `setGlobalDispatcher()`, `NODE_USE_ENV_PROXY=1` and `NODE_EXTRA_CA_CERTS` work as before.
- **Node.js, html the gateway rewrites** (pierced pages, soft navigations): the gateway asks only for encodings it can decode (`gzip`, `deflate`, `br`, and `zstd` on Node.js 22.15+), decodes the html, rewrites it, and sends it in the encoding it arrived in, still streaming. Before, html that a function `endpoint` returned still compressed was pierced as garbage. Rewritten responses get `Vary: Accept-Encoding`.

Rewritten html that arrives uncompressed still leaves uncompressed. If compression in front of the gateway should do all the compressing, turn the gateway's part off with the new `recompressHtml` option of `getNodeMiddleware()`:

```js
import { getNodeMiddleware } from 'web-fragments/gateway/node';

app.use(compression());
app.use(getNodeMiddleware(gateway, { recompressHtml: false }));
```

Other changes you may notice on Node.js:

- An app shell that answers a page the gateway pierces in an encoding it wasn't asked for and that can't be decoded now gets a `502 Bad Gateway` and a logged error, instead of a page without its fragment. A fragment endpoint that does so is handled as a failed endpoint (`onEndpointFetchError`).
- An `endpoint` function that only decides where a request goes keeps compression intact if it returns an origin or a `Request`, instead of calling `fetch()`, which decodes the response:

  ```js
  // before: assets and data reach the client uncompressed
  endpoint: (request, init) => {
  	const { pathname, search } = new URL(request.url);
  	return fetch(new Request(new URL(pathname + search, lookUpAppOrigin(request)), request), init);
  },

  // after: they reach the client as the fragment's server compressed them
  endpoint: (request) => lookUpAppOrigin(request),
  ```

- The gateway sets the `Accept-Encoding` of a `Request` that a function returns, to what the client accepts. A value that the function sets has no effect.
- A function `endpoint` that returns the response of `fetch()` gets the stale `Content-Encoding` and `Content-Length` headers of the payload `fetch()` decoded dropped. A function that builds a new response from a decoded `br` response has to drop them itself, see [Compression](https://web-fragments.dev/documentation/gateway/#compression).
- A function that replaces the global `fetch()`, such as a mock in your tests or [MSW](https://mswjs.io), no longer applies to requests that the gateway sends. Mock them with undici's `MockAgent`:

  ```js
  // before
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
  	new Response('<p>2 items</p>', { headers: { 'content-type': 'text/html' } }),
  );

  // after
  import { MockAgent, setGlobalDispatcher } from 'undici';

  const mockAgent = new MockAgent();
  setGlobalDispatcher(mockAgent);
  mockAgent
  	.get('https://cart.internal')
  	.intercept({ path: '/cart/items' })
  	.reply(200, '<p>2 items</p>', { headers: { 'content-type': 'text/html' } });
  ```

  If your app needs its own `fetch()` for a fragment, call it in an `endpoint` function:

  ```js
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	endpoint: (request, init) => {
  		const { pathname, search } = new URL(request.url);
  		return fetch(new Request(new URL(pathname + search, 'https://cart.internal'), request), init);
  	},
  	// ...
  });
  ```

- When a fragment can't be reached, `onEndpointFetchError` and the error page get the error of the connection, such as `connect ECONNREFUSED`, and no longer `fetch failed` with that error as its `cause`.
- Fragment endpoints no longer get the headers that `fetch()` adds by itself: `accept: */*`, `accept-language: *`, `sec-fetch-mode: cors` and `user-agent: node`.
- A client that sends no `Accept-Encoding` gets rewritten html uncompressed.
- When a client disconnects, the gateway aborts its request to the fragment endpoint, also while it waits for the app shell or for a fragment that has gone quiet.
- A fragment that can't be fetched is logged with its id, the request and the reason.
- The headers of a response are sent right away, not with the first byte of its body. An `EventSource` opens before its first event.
- An app shell's repeated `Set-Cookie` headers stay separate on pierced pages.

In development mode on Cloudflare Workers, the gateway no longer sets `Content-Encoding: identity` on compressed fragment assets and data responses. That worked around Wrangler and the Cloudflare Vite plugin holding back compressed responses ([workers-sdk#6577](https://github.com/cloudflare/workers-sdk/issues/6577), [#8004](https://github.com/cloudflare/workers-sdk/issues/8004)), which is fixed in wrangler 4.176.2, miniflare 5.20261217.1 and @cloudflare/vite-plugin 2.2.2. Upgrade to them to keep streamed fragment responses streaming in `wrangler dev`; with older versions they still work, but arrive only once they end.

Also in development mode, the gateway no longer rewrites `Accept-Encoding: zstd` to `gzip, br` on fragment requests. That workaround for [workers-sdk#9522](https://github.com/cloudflare/workers-sdk/issues/9522) isn't needed anymore: current Wrangler and the Cloudflare Vite plugin already set every incoming request's `Accept-Encoding` to `br, gzip`, as Cloudflare does in production.

On a Node.js server, use `getNodeMiddleware()`. `getWebMiddleware()` still works on Node.js, for platforms such as Vercel Routing Middleware, but `fetch()` decodes every compressed response there, so everything leaves it uncompressed. On Bun it no longer drops stale headers either, and Bun isn't supported. To move a Node.js server:

```js
// before
import { getWebMiddleware } from 'web-fragments/gateway';
// after, on a Node.js server
import { getNodeMiddleware } from 'web-fragments/gateway/node';

app.use(getNodeMiddleware(gateway));
```

See [Compression](https://web-fragments.dev/documentation/gateway/#compression).
