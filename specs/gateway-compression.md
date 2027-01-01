# Gateway compression

How the gateway treats compressed requests and responses, and why. Read this before you change anything that touches `Content-Encoding`, `Accept-Encoding`, or how the gateway sends requests to fragments.

- **Users read:** [Compression](https://web-fragments.dev/documentation/gateway/#compression) in the docs
- **Discussed in:** [RFC 435](https://github.com/web-fragments/web-fragments/discussions/435)
- **Code:** `packages/web-fragments/src/gateway/middleware/`, see the [code map](#code-map)

## Summary

The gateway sits between a client, an app shell and fragments. **It stays out of their compression.** What it doesn't change, it passes through byte for byte. It decodes only the html that it has to rewrite, as a stream, and on Node.js it sends that html on in the encoding it arrived in.

The core (`web.ts`) has no compression code. It says which responses it is going to rewrite (`wfDecompress: true`), and relies on one promise: **a body it asked to rewrite arrives decoded.** Each runtime keeps that promise in its own way. Cloudflare Workers and browsers do it by themselves. `getNodeMiddleware()` needs almost all of the code.

## Where compression happens

Each hop negotiates its own compression, with its own `Accept-Encoding` and `Content-Encoding`. The gateway sits in the middle, so what it asks for on C, D and E decides what can reach the client on A and B.

```mermaid
flowchart LR
  client["<b>Client</b><br>browser"]
  front["<b>In front (optional)</b><br>CDN, proxy or<br>compression middleware"]
  gateway["<b>Gateway</b><br>web-fragments middleware"]
  shell["<b>App shell</b><br>host app behind next()"]
  sent["<b>Fragment server</b><br>string endpoint, or a function<br>that returns an origin or a Request"]
  fn["<b>Endpoint function</b><br>that returns a Response:<br>calls fetch(), or is an app itself"]
  client <-- A --> front
  front <-- B --> gateway
  gateway -- C --> shell
  gateway -- "D: the gateway sends the request" --> sent
  gateway -- "E: the function answers" --> fn
  style front stroke-dasharray: 5 5
  style gateway stroke-width:3px
```

The difference between D and E matters most. On D the gateway controls the request, so it can keep the bytes as they are. On E it gets a finished `Response`, and has to find out if the body still matches its headers.

## Rules

These have to stay true. Most bugs in this area came from breaking one of them.

1. **Pass through what isn't rewritten**, with its bytes and end-to-end headers untouched: assets, data, redirects, error pages, unpierced pages. Where `fetch()` can't be told not to decode, drop the stale headers and nothing else.
2. **Decode only the html that is rewritten**, as a stream, and send it on in the encoding it arrived in. Never compress html that arrived uncompressed.
3. **Never narrow the client's `Accept-Encoding`** for a response that is passed through. Narrow it only when the gateway knows that it will rewrite the response.
4. **Never send an encoding that the client didn't accept.**
5. **A fix for one runtime stays in that runtime's code.** The core doesn't check which runtime it is on in order to handle an encoding.
6. **`Content-Encoding` always matches the body.** A decoded body never keeps the headers of the encoded one.
7. **Everything streams, with backpressure.** Nothing reads a whole body into memory.

## Which responses are rewritten

| Request                                                            | App shell's response | Fragment's response |
| ------------------------------------------------------------------ | -------------------- | ------------------- |
| Hard navigation to a page with a pierced fragment                  | **rewritten**        | **rewritten**       |
| Hard navigation with `piercing: false`                             | passed through       | not requested       |
| Soft navigation: `<web-fragment>` loads html                       | not requested        | **rewritten**       |
| Everything else: scripts, styles, images, a fragment's own `fetch` | not requested        | passed through      |

An app shell response that turns out to be a redirect, an error or not html can't be pierced, so it is passed through, although it was requested as one to rewrite.

## How it works

### The core states an intent, each runtime acts on it

```mermaid
flowchart TB
  web["<b>getWebMiddleware()</b>"]
  node["<b>getNodeMiddleware()</b>"]
  core["<b>Core (web.ts): no compression code</b><br>A body it asked to rewrite arrives decoded"]
  native["<b>Cloudflare Workers, Service Workers</b><br>getWebMiddleware()<br>Nothing to do: the runtime<br>decodes what is read"]
  decoding["<b>Deno, Node.js with fetch()</b><br>getWebMiddleware()<br>fetch() has decoded the body:<br>drop the stale headers"]
  raw["<b>Node.js with undecoded fetch() and node:zlib</b><br>getNodeMiddleware()<br>Pass bytes through. Decode html to<br>rewrite, compress it again on the way out"]
  web --> core
  node --> core
  core -- "wfDecompress" --> native
  core -- "wfDecompress" --> decoding
  core -- "wfDecompress" --> raw
  style core stroke-width:3px
```

The core gives its `DecompressIntent` (`{ wfDecompress?: boolean }`) to `next()`, for the app shell, and to the three functions of a `GatewayRuntime`, for fragments:

| Function             | When                                                                                               | Cloudflare Workers, Service Workers | `getNodeMiddleware()`                               | `getWebMiddleware()` on Deno and Node.js                                        |
| -------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `prepareRequest`     | Before the request goes to the fragment, or to its `endpoint` function                             | nothing                             | If `wfDecompress`: narrows `Accept-Encoding`        | If `wfDecompress`: asks for `identity`                                          |
| `sendRequest`        | For a string `endpoint`, and for the origin or `Request` that an `endpoint` function returned      | `fetch()`                           | `fetchUndecoded()`, then decodes if `wfDecompress`  | `fetch()`, then drops the stale headers. If `wfDecompress`: asks for `gzip, br` |
| `receiveAppResponse` | For a `Response` that the app made, in an `endpoint` function or an `onEndpointFetchError` handler | nothing                             | Finds out if the body is encoded, decodes if needed | Drops the stale headers of a `fetch()` response                                 |

All of this is internal. A user's `next()` or `endpoint` function never sees the intent.

**Why an intent, and not the encodings?** Only the core knows if it is going to rewrite a response, and only the runtime knows how bodies arrive. Earlier designs mixed the two, and each fix for one runtime broke another one.

### `Accept-Encoding`

- **Passed through:** the client's header goes to the fragment and the app shell as it is, or not at all if the client sent none. The response goes to that client, so only the client knows what it accepts.
- **Rewritten, on Node.js:** the same header without what `node:zlib` can't decode, in the same order and with the same q-values. `br, dcb;q=0.9, gzip;q=0.5` becomes `br, gzip;q=0.5`. If nothing is left, it is `identity`. If the client sent none, none is sent, and the client gets uncompressed html. The result is an encoding that both the client and the gateway understand, so rule 4 follows from it.
- **A `Request` that an `endpoint` function returns** always gets the header that the gateway chose, whatever the function set. The function can't know what the client accepts _and_ what the gateway can decode.

Compression middleware in front of the gateway shares the node request object with the app shell. So the narrowed header is put on that object for the app shell, and the client's own header is put back once the app shell has answered.

### Cloudflare Workers: let the runtime do it

workerd decodes a body when `HTMLRewriter` reads it, and passes on the original bytes of a body that nothing reads. That is exactly what the gateway needs, so there is no code for it, with one exception: the core drops `Content-Encoding` from html that it rewrote. With that header, workerd compresses the html again, but without flushing, so the visitor gets nothing until the page has ended ([workerd#9117](https://github.com/cloudflare/workerd/issues/9117)). Without the header the html streams, and Cloudflare's edge compresses it, except with `Cache-Control: no-transform`.

### Node.js: request without decoding

`fetch()` on Node.js decodes every compressed response, keeps the `Content-Encoding` and `Content-Length` of the encoded body, and has no option to turn that off. So `node-fetch.ts` calls `fetch()`, and hides the `Content-Encoding` from it. Without that header, there is nothing to decode.

`fetch()` comes from [undici](https://undici.nodejs.org), which is built into Node.js. It hands every request to a _dispatcher_, which sends it and reports the response to a handler. The dispatcher can be passed to `fetch()` as an option:

```text
fetch(url, { dispatcher })
  │
  ▼  our dispatcher
  ├─► takes out the headers that fetch() added
  ├─► global dispatcher: connections, certificates, proxies, caches, mocks ──► origin
  └─◄ renames the Content-Encoding of the response, before fetch() sees it
  │
  ▼  toResponse() renames it back
```

**Why the global dispatcher, and not our own?** Apps and platforms replace it: with `setGlobalDispatcher()` for private certificates or timeouts, with a mock in tests, and [Watt](https://platformatic.dev) for the addresses of its apps (`http://cart.plt.local`) and its cache. All of that then applies to the gateway too, as does a replaced `fetch()`. How we find it isn't documented by Node.js, see [below](#undocumented-where-nodejs-keeps-the-global-dispatcher).

**Why is the encoding renamed, and not kept in a variable?** The app or its framework can replace `fetch()` with a function that caches responses or shares one between requests. Our dispatcher doesn't run for a response from that cache, so what belongs to a response has to travel with it, in the header `web-fragments-content-encoding`. One that an origin sends is dropped. A plain `fetch()` of the app that finds such a response in the cache gets the encoded bytes, so a shared cache needs separate keys for the gateway's requests.

What `fetch()` doesn't do for us:

- **Headers:** it adds `accept`, `accept-language`, `sec-fetch-mode`, `user-agent` and an `accept-encoding`. Our dispatcher takes them out again. It recognizes them by their name and value, so that headers that a replaced `fetch()` sets stay that way. For a header that it removes, the origin gets the default of `fetch()`, as with any `fetch()`. The values differ between versions of undici and between `http` and `https`, so a new version of Node.js can need another one in the list. A test notices.
- **Uploads:** before undici 8 (Node.js 26), `fetch()` copies the request in case it has to send it again with credentials, and so keeps the whole upload in memory. It doesn't if the request has `window: null` and `redirect: 'error'`. So uploads are sent with these on Node.js 22 and 24, and a redirect is hidden from `fetch()` like a `407`.
- **Unread request bodies:** the client sends its whole upload before its next request on the same connection, so somebody has to read or cancel it. `fetch()` doesn't if it can't connect, so `Exchange.abort()` does, and the adapter then skips the rest.
- **Body length:** undici checks it against the `Content-Length`, but versions 6 and 7 then never settle the request if the body is too long. So `node-fetch.ts` checks it first. A wrong length must fail: the origin could take a part of this request for the next one on the connection, which can be another visitor's.
- **Aborts:** see [Abort signals and memory](#abort-signals-and-memory-on-nodejs).
- **Statuses:** it answers a `407` with an error, and sends the request again after a `421`. So our dispatcher reports a `400`, and the real status travels in the header `web-fragments-status`.
- **Responses without a body:** a `304` may have the `Content-Length` of the full response. undici 6 waits for that body, and keeps the connection for 5 minutes. So `toResponse()` ends such a request itself.
- **Retry:** once, for a `GET` or `HEAD` without a body, if the connection broke before the response started. The origin can close an idle connection at the moment it is reused. undici doesn't say if a connection that was reset had been used before, so a request can reach an origin twice if it resets a new connection.

### Undocumented: where Node.js keeps the global dispatcher

> [!WARNING]
> This is the only undocumented API of Node.js that the gateway relies on.

The `dispatcher` option of `fetch()` [is documented](https://nodejs.org/api/globals.html#custom-dispatcher), but how to get the global dispatcher without the `undici` package isn't. It's in one function, `getGlobalDispatchers()` in `node-fetch.ts`, and its two names start with `UNDOCUMENTED_`:

```ts
globalThis[Symbol.for('undici.globalDispatcher.1')]; // used by fetch() in Node.js 22 and 24 (undici 6 and 7)
globalThis[Symbol.for('undici.globalDispatcher.2')]; // used by fetch() in Node.js 26 (undici 8)
```

- **Two names:** `fetch()` passes a _handler_ with each request, whose methods the dispatcher calls when the response arrives. undici 8 renamed these methods, for example `onHeaders()` to `onResponseStart()`. So it keeps its dispatcher under a new name, and under the old one a wrapper that still calls the old methods. Our dispatcher looks at the handler it gets, and passes the request on to the global dispatcher that knows its methods.
- **When it exists:** undici sets it when it loads, and the first `Request` loads it, so it's always there when the gateway sends a request.
- **Who uses it:** `send()` checks that the global dispatcher exists before it passes ours to `fetch()`. Our dispatcher, from `#createDispatcher()`, then hands each request on to it.
- **Why we trust it:** every copy of undici finds the shared dispatcher this way, so `setGlobalDispatcher()` of the `undici` package depends on it too. The [README of undici 8](https://github.com/nodejs/undici#undicisetglobaldispatcherdispatcher) names both symbols. The docs of undici 6 and 7 and of Node.js don't.
- **If it moves:** nothing breaks. The response then arrives decoded, `fetchUndecoded()` says so in `bodyState`, and the stale headers are dropped. Only compression is lost.
- **How we'd notice:** the tests fail on that version of Node.js. One test hides the symbols, to check that pages keep working: "can be missing, and then the response says that fetch() decoded it" in `node-fetch.spec.ts`.
- **What to do then:** add the new place to `getGlobalDispatchers()`, or go back to `node:http`, see the [design log](#2027-01-requests-to-fragments-go-through-fetch-again-on-nodejs).

### Node.js: receive, and know if a body is encoded

`receiveResponse()` in `node-encoding.ts` needs to know if the headers of a response are true:

| Response                                                 | Encoded as its headers say?                                                                                     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The app shell's, or one that `fetchUndecoded()` received | Yes, unless something bypassed the dispatcher, such as a mocked `fetch()`. Then it is treated like the app's.   |
| Made by the app, with a `url`                            | No. Only `fetch()` sets `url`, and it has decoded the body. The headers are stale.                              |
| Made by the app, without a `url`                         | The first bytes tell for `gzip`, `deflate` and `zstd`. `br` has no signature, so its headers are taken as true. |

The first decoded chunk has to arrive before the response is used. A body that can't be decoded then still gets the fragment's error fallback, and a failure later aborts the response. **Why not buffer the html?** It would catch every failure, but nothing would stream.

The encoding that was removed is noted in an internal header, `x-wf-decoded-encoding`. **Why a header?** The core builds new `Response` objects as it rewrites, and headers are what survives that. A copy of the header from an upstream is dropped, and it never reaches the client.

### Node.js: compress again on the way out

`web-to-node-adapter.ts` takes the internal header off the response, and encodes the html again if the client accepts that encoding and `recompressHtml` isn't `false`. A pierced page takes the app shell's encoding, whatever the fragment used.

- **Flush after 10 ms**, not after every chunk. The html rewriter emits several tiny chunks for each element, and a flush after each made a real page 7 to 10% bigger. Without any flush, a compressor holds the html back.
- **Take no input while the output is full.** Node's `Transform` streams, `node:zlib` included, take more input whenever a write by itself gives no output. Here the timer gives it. With a `Transform`, a client that stopped reading made the gateway collect the rest of the page in memory.
- **`Z_SYNC_FLUSH`** for gzip and deflate. The default of `node:zlib` is a full flush, which forgets the text so far, and made a page that trickles in 63% bigger instead of 14%.
- **`br` at quality 4.** The default in `node:zlib` is 11, which is far too slow for a stream.
- **On by default.** The gateway took the compression away, so it puts it back. `recompressHtml: false` is for hosts with better compression in front.

### `getWebMiddleware()` on Deno and Node.js

Netlify Edge Functions run on Deno, and Vercel Routing Middleware on Node.js. On both, `fetch()` decodes a body and keeps the stale headers, and the gateway can't replace `fetch()`, because `web.ts` has to run everywhere. So it drops the headers of what `fetch()` decoded (`getStaleEncodings()` has the list), and responses leave the gateway uncompressed. A response without a `url` can be one that a function rebuilt, so its first bytes tell if it's still encoded, as on Node.js above.

For html that it rewrites, it asks for `gzip, br` when it sends the request itself. It asks an `endpoint` function and the app shell for `identity`, because they may answer without `fetch()`, and then nothing decodes the html.

### Headers of rewritten html

- `Content-Encoding`, `Content-Length`, digests and `Accept-Ranges` are dropped, because they describe the original bytes. Node.js sets `Content-Encoding` again when it compresses.
- A strong `ETag` is weakened for a soft navigation. A pierced page loses the app shell's validators, because they say nothing about the fragment in it.
- `Vary` gets `Accept-Encoding` on Node.js, because the gateway narrowed that header.
- `Range` isn't forwarded, because a part of a page can't be rewritten.
- `HEAD` gets the headers that a `GET` would have.

### Failures

- **A fragment** that can't be fetched or decoded goes to `onEndpointFetchError`, and is logged with its id.
- **An app shell** that answers in an encoding it wasn't asked for, and that can't be decoded, gets a `502` and a logged error. **Why not pass the page on without its fragment?** Nobody would notice that the fragment is missing.
- **A client that leaves** is normal, so nothing is logged. The request to the fragment is aborted, also while the gateway waits for the app shell, or for a fragment that has gone quiet. A response that an app built has no request to abort, so its body is cancelled. That includes the time in which the gateway waits for its first bytes to tell if it's encoded: `peek()` gets the `clientSignal` for that.

### Abort signals and memory on Node.js

A `Request` made from another one follows its signal through a weak reference. If a `Request` in between is garbage collected, the abort never arrives. These things take care of that, and all are easy to break:

- **`clientSignal`** goes to `fetchUndecoded()` directly, so that the request to the fragment is aborted however a function built its `Request`.
- **The dispatcher's `abort()`** is called directly as well. `fetch()` makes a `Request` internally, and stops listening once that is collected. Don't call it from a listener of the signal passed to `fetch()`: undici 6 and 7 hold on to that signal until the `Request` is collected, so a listener that leads back to it leaks the whole request, about 17 KB.
- **`responseOfBody`** keeps the response of `fetch()` alive as long as its body. undici cancels the body of a collected response if nobody reads it yet, for example while the gateway waits for the app shell.
- **`requestsInUse`** keeps the requests in between alive, for functions that listen to `request.signal`. The adapter adds an entry for each request, and **deletes it when the response closes**. Without the deletion every pierced page leaks: undici holds on to the client's signal until the requests that follow it are collected, the signal holds on to its listeners, and those lead back to the requests.

## Known limits

- **A function that calls `fetch()`** gets decoded responses, so its assets and data leave uncompressed. Returning an origin or a `Request` avoids that. A function that builds a new response from a fetched `br` response has to drop the stale headers itself.
- **On Node.js 22**, undici replaces the connection of an aborted or cancelled request with a spare one, which stays idle. So a test can't count connections to find out if a request was aborted.
- **A function that returns a `206` from its own `fetch()`** passes on stale headers if the range is encoded. Return an origin or a `Request` if ranges matter.
- **Bun** isn't supported, and nobody has checked what its `fetch()` does.
- **On Node.js, undici's `MockAgent`** can't match the body of a request that the gateway sends, because it is a stream. Match the method and the path.
- **`setGlobalDispatcher()` of undici 6** has no effect on Node.js 26, neither on `fetch()` nor on the gateway.
- **`fetch()` refuses some [ports](https://fetch.spec.whatwg.org/#port-blocking)**, such as 6000 or 10080. A fragment endpoint can't use them on Node.js.
- **An origin that sends `100 Continue` without being asked** fails on Node.js, because undici treats it as an error.
- **A fragment that answers an upload before it has read it** doesn't get the rest over HTTP/1.1 on Node.js, because undici closes the connection once the response is complete. A plain `fetch()` does the same. So a fragment has to read the whole upload before it ends its response.
- **On Node.js 22 and 24, a function that replaces `fetch()`** sees `redirect: 'error'` for uploads. If it sends them without the dispatcher that it got, it fails on a redirect.
- **A `HEAD` request** closes its connection to the fragment on Node.js. undici does that on purpose, because some origins send a body that they shouldn't.

## Code map

All in `packages/web-fragments/src/gateway/middleware/`:

| File                     | What to find there                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `web.ts`                 | The core: `DecompressIntent`, `GatewayRuntime`, `getStaleEncodings()`, `fetchFragment()`, `requestsInUse`, `ORIGINAL_BODY_HEADERS` |
| `node.ts`                | `getNodeMiddleware()`, the `recompressHtml` option, `nodeRuntime`                                                                  |
| `node-fetch.ts`          | `fetchUndecoded()`: `fetch()` without its decoding                                                                                 |
| `node-encoding.ts`       | `narrowAcceptEncoding()`, `receiveResponse()`, `createEncoder()`: everything about encodings on Node.js                            |
| `web-to-node-adapter.ts` | Runs the core as Express/Connect middleware: requests and decodes the app shell, compresses rewritten html again                   |

A pierced page on Node.js, step by step:

```text
client ── Accept-Encoding: br, zstd, dcb
  │
  ▼  web.ts: a hard navigation that is pierced, so wfDecompress: true for both
  ├─► next()            adapter asks the app shell for "br, zstd"  ◄── br    ── decode ─┐
  └─► prepareRequest    narrows to "br, zstd"                                           │
      sendRequest       fetchUndecoded() to the fragment           ◄── zstd  ── decode ─┤
                                                                                        ▼
client ◄── Content-Encoding: br ◄── adapter compresses again ◄── web.ts pierces and rewrites
```

## Changing it

**Tests:** in `packages/web-fragments`, run `pnpm test:unit` and `pnpm test:gateway`, on the oldest supported Node.js and on a newer one. `fetch()` and `node:zlib` differ between them: only newer versions of Node.js decode `zstd` in `fetch()`.

| Test                                                            | Covers                                                                                                                                                           |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/gateway/compression.spec.ts`                              | Node.js end to end: real servers, and a client that doesn't decode. Runs every kind of `endpoint` with every encoding. A new kind goes into its `ENDPOINTS` map. |
| `test/gateway/workerd.spec.ts`                                  | The same on workerd, with miniflare                                                                                                                              |
| `node-encoding`, `node-fetch`, `web-to-node-adapter` `.spec.ts` | Unusual bodies, headers and connections, next to the source                                                                                                      |

- **Test with a client that doesn't decode**, such as `node:http`. `fetch()` hides wrong headers, because it decodes for you.
- **Test streaming with html that arrives in parts, on a deployed Worker too.** A local one doesn't show what the edge does.
- **Test aborts with a garbage collection in between**, see `collectGarbage()`. Without one, they pass by luck.

**To add an encoding on Node.js**, add it to `ADVERTISED_ENCODINGS`, `createDecoder()`, `createZlibEncoder()` and, if it has one, `SIGNATURES`.

**To add a runtime**, find out what its `fetch()` does with a compressed body and with the headers, and write a `GatewayRuntime` for it. The core shouldn't change.

## Design log

The newest entry comes first. Add one when the design changes.

### 2027-01: Requests to fragments go through `fetch()` again on Node.js

The first version of this design sent them with `node:http`. That kept the bytes, but it bypassed everything that hooks into `fetch()`: `setGlobalDispatcher()`, mocks, and Watt, where a fragment with the endpoint `http://cart.plt.local` couldn't be reached at all. Hiding the `Content-Encoding` in a dispatcher keeps both, without a dependency. The price is that we rely on [where Node.js keeps the global dispatcher](#undocumented-where-nodejs-keeps-the-global-dispatcher), which is undocumented. If that ever stops working for good, `node:http` is the way back: its version of `node-fetch.ts` is in the history.

Tried on the way, and dropped:

- **Keeping the encoding in a variable** of the request, instead of in a header of the response. The second response from a `fetch()` that caches then had compressed bytes and no `Content-Encoding`.
- **Replacing all request headers** by the gateway's. That also threw away what a replaced `fetch()` had added, such as credentials.
- **Calling `fetch()` with only a dispatcher.** All tests passed, and measuring a 100 MB upload showed it in memory as a whole on Node.js 22 and 24.
- **Aborting with a listener of the signal that `fetch()` gets.** All tests passed, and a measurement of the heap showed the leak described in [Abort signals and memory](#abort-signals-and-memory-on-nodejs).

### 2026-12: One design for all runtimes ([RFC 435](https://github.com/web-fragments/web-fragments/discussions/435), [#434](https://github.com/web-fragments/web-fragments/pull/434))

Moved all encoding code out of the core, into the Node.js middleware, and stopped decoding what isn't rewritten. Tried on the way, and dropped:

- **Forwarding the client's `Accept-Encoding` for rewritten html too.** Pages failed whenever the upstream picked an encoding that the gateway can't decode.
- **Three encoding hooks in the core.** The core still decided when to decode and encode. An intent is enough.
- **An `endpointFetcher` that each runtime built for each fragment.** It called the app's function and received its response in one step, which left no place to send a `Request` that the function returns ([#518](https://github.com/web-fragments/web-fragments/pull/518)). The three functions of `GatewayRuntime` replaced it.
- **No support for `getWebMiddleware()` on Node.js.** For a while it passed on decoded bodies with stale headers there, with a note in the docs. A review found that Vercel Routing Middleware runs on Node.js by default, and that this would have broken its assets.
- **Asking everything on Deno for `gzip, br`.** An app in the same process then compressed its html, nothing decoded it, and the page had binary garbage in it.
- **Keeping requests alive in a map without deleting them.** It fixed lost aborts, and leaked 9 to 17 KB per pierced page. The tests of the fix passed, and only a measurement of the heap showed it.
- **Flushing the encoder after every chunk**, and then with the default, full flush. Both made pages bigger, see above.
- **Asking for every encoding when the client sent no `Accept-Encoding`.** RFC 9110 allows it, but simple clients then got compressed html that they can't read.
- **Keeping `Content-Encoding` on rewritten html on Workers.** Our first test of a deployed Worker seemed to show that this streams. A closer test, with html sent in parts half a second apart, showed that it arrives at the end.
- **The `undici` package for the requests to fragments.** It would keep `setGlobalDispatcher()` working, but it is a 2.2 MB dependency with frequent security advisories, mostly for features that the gateway wouldn't use.
- **Detecting `br` by decoding the first chunk.** Of 4,306 text files, 3.3% decoded as `br` without an error.
- **Workarounds for `wrangler dev`**, which handled `zstd` and `identity` wrongly. We fixed those bugs in Cloudflare's tools instead.

### 2026-12: `endpoint` functions can return an origin or a `Request` ([#518](https://github.com/web-fragments/web-fragments/pull/518))

Most functions only choose where a request goes, but had to call `fetch()`, which decodes. Documenting how to drop stale headers wasn't enough: a production user had to strip headers and lost compression. Now the gateway can send the request for them.

### Before: one fix per bug

[#318](https://github.com/web-fragments/web-fragments/pull/318), [#326](https://github.com/web-fragments/web-fragments/pull/326), [#328](https://github.com/web-fragments/web-fragments/pull/328), [#335](https://github.com/web-fragments/web-fragments/pull/335) and [#420](https://github.com/web-fragments/web-fragments/pull/420) each fixed a page or an asset that arrived broken, by checking in the core for a runtime, an encoding or a kind of endpoint. They found the cases that this design covers, and many of their tests live on. Together they had two problems:

- To be able to decode everything, the gateway asked for fewer encodings than the client accepts, also for assets.
- Everything that `fetch()` had decoded left Node.js uncompressed, and nobody noticed, because nothing failed.

The lesson: ask first if the gateway has to touch a body at all.
