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
  raw["<b>Node.js with node:http and node:zlib</b><br>getNodeMiddleware()<br>Pass bytes through. Decode html to<br>rewrite, compress it again on the way out"]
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
| `prepareRequest`     | Before the request goes to the fragment, or to its `endpoint` function                             | nothing                             | If `wfDecompress`: narrows `Accept-Encoding`        | If `wfDecompress`, or for a range: asks for `identity`                          |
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

`fetch()` on Node.js decodes every compressed response, keeps the `Content-Encoding` and `Content-Length` of the encoded body, and has no option to turn that off. So `node-fetch.ts` sends requests with `node:http(s)`. It has to do what `fetch()` did before:

- **Framing:** exactly one of `Content-Length` and `Transfer-Encoding` for a body, none without a body, and a failure if the length doesn't match. Otherwise the origin could take a part of this request for the next one on the connection, which can be another visitor's.
- **Settling:** every request resolves or rejects. An error never becomes an uncaught exception, which would end the process.
- **Limits:** 10 seconds to connect and 5 minutes without data, like `fetch()`. A response that waits for a slow client doesn't time out.
- **Retry:** once, for a `GET` or `HEAD` without a body, if the origin closed the idle connection it was sent on.

### Node.js: receive, and know if a body is encoded

`receiveResponse()` in `node-encoding.ts` needs to know if the headers of a response are true:

| Response                                                 | Encoded as its headers say?                                                                                     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The app shell's, or one that `fetchUndecoded()` received | Yes                                                                                                             |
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

The CDNs of both platforms compress what leaves the gateway, with `br` or `gzip`, and don't hold a stream back while they do. Netlify's leaves a response with `Cache-Control: no-transform` as it is.

**Ranges are requested uncompressed.** A part of a compressed body can't be decoded by itself, but `fetch()` tries to: Deno fails, and Node.js returns an empty body.

For html that it rewrites, it asks for `gzip, br` when it sends the request itself. It asks an `endpoint` function and the app shell for `identity`, because they may answer without `fetch()`, and then nothing decodes the html.

### Keep the bodies of `fetch()` alive on Node.js

On Node.js, `fetch()` cancels the body of a response that is garbage collected, unless somebody reads the body by then. `new Response(response.body)` doesn't keep the original response in memory, and the gateway reads a pierced page only once both of its parts have arrived. The part that came first could be empty, without an error. So everything that may come from `fetch()` goes through `keepBodyReadable()`: it holds on to a response with a `url` for as long as its body is in use, and starts to read one without a `url`, which a function may have rebuilt from a response that the gateway never sees.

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

A `Request` made from another one follows its signal through a weak reference. If a `Request` in between is garbage collected, the abort never arrives. Two things take care of that, and both are easy to break:

- **`clientSignal`** goes to `fetchUndecoded()` directly, so that the request to the fragment is aborted however a function built its `Request`.
- **`requestsInUse`** keeps the requests in between alive, for functions that listen to `request.signal`. The adapter adds an entry for each request, and **deletes it when the response closes**. Without the deletion every pierced page leaks: undici holds on to the client's signal until the requests that follow it are collected, the signal holds on to its listeners, and those lead back to the requests.

## Known limits

- **A function that calls `fetch()`** gets decoded responses, so its assets and data leave uncompressed. Returning an origin or a `Request` avoids that. A function that builds a new response from a fetched `br` response has to drop the stale headers itself.
- **On Node.js 22**, cancelling the response of `fetch()` doesn't close its connection. A function that calls `fetch()` itself can hold one open after a visitor left. Node.js 24 closes it.
- **A function that returns a `206` from its own `fetch()`** passes on stale headers if the range is encoded. Return an origin or a `Request` if ranges matter.
- **Vercel doesn't tell Routing Middleware that a client left**, so the fragment's response is read to its end. `supportsCancellation` in `vercel.json` has no effect there. It works in Vercel Functions, with `getNodeMiddleware()`.
- **`next()` of Vercel Routing Middleware** returns an empty response that tells Vercel to go on, and not the page. An app has to fetch its app shell itself, see [Getting started](https://web-fragments.dev/documentation/getting-started/#vercel). If it doesn't, the page is served without its fragment, and nothing reports it.
- **Bun** isn't supported, and nobody has checked what its `fetch()` does.
- **`setGlobalDispatcher()`** and a mocked `fetch()` don't apply to requests that the gateway sends on Node.js.

## Code map

All in `packages/web-fragments/src/gateway/middleware/`:

| File                     | What to find there                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `web.ts`                 | The core: `DecompressIntent`, `GatewayRuntime`, `getStaleEncodings()`, `fetchFragment()`, `requestsInUse`, `ORIGINAL_BODY_HEADERS` |
| `node.ts`                | `getNodeMiddleware()`, the `recompressHtml` option, `nodeRuntime`                                                                  |
| `node-fetch.ts`          | `fetchUndecoded()`, the http client                                                                                                |
| `node-encoding.ts`       | `narrowAcceptEncoding()`, `receiveResponse()`, `createEncoder()`: everything about encodings on Node.js                            |
| `body-encoding.ts`       | `keepBodyReadable()`, and what tells if a body is encoded: `SIGNATURES`, `peek()`                                                  |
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
- **Test bodies and aborts with a garbage collection in between**, see `collectGarbage()`. Without one, they pass by luck.

**To add an encoding on Node.js**, add it to `ADVERTISED_ENCODINGS`, `createDecoder()`, `createZlibEncoder()` and, if it has one, `SIGNATURES`.

**To add a runtime**, find out what its `fetch()` does with a compressed body and with the headers, and write a `GatewayRuntime` for it. The core shouldn't change.

## Design log

The newest entry comes first. Add one when the design changes.

### 2026-12: Tested on Netlify and Vercel ([#529](https://github.com/web-fragments/web-fragments/issues/529))

About 80 kinds of requests, sent to deployed test sites on both platforms, confirmed the design, and found three bugs in it: bodies that Node.js lost to garbage collection (2 of 12 pierced pages on Vercel), ranges of compressed files, and stale headers in responses to `HEAD`. `getNodeMiddleware()` also crashed in Vercel Functions, whose `writeHead()` calls `flushHeaders()`, which the gateway took for the app shell's. Local tests had found none of these, so test a new platform on a real deployment.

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
- **The `undici` package instead of `node:http`.** It would keep `setGlobalDispatcher()` working, but it is a 2.2 MB dependency with frequent security advisories, mostly for features that the gateway wouldn't use.
- **Detecting `br` by decoding the first chunk.** Of 4,306 text files, 3.3% decoded as `br` without an error.
- **Workarounds for `wrangler dev`**, which handled `zstd` and `identity` wrongly. We fixed those bugs in Cloudflare's tools instead.

### 2026-12: `endpoint` functions can return an origin or a `Request` ([#518](https://github.com/web-fragments/web-fragments/pull/518))

Most functions only choose where a request goes, but had to call `fetch()`, which decodes. Documenting how to drop stale headers wasn't enough: a production user had to strip headers and lost compression. Now the gateway can send the request for them.

### Before: one fix per bug

[#318](https://github.com/web-fragments/web-fragments/pull/318), [#326](https://github.com/web-fragments/web-fragments/pull/326), [#328](https://github.com/web-fragments/web-fragments/pull/328), [#335](https://github.com/web-fragments/web-fragments/pull/335) and [#420](https://github.com/web-fragments/web-fragments/pull/420) each fixed a page or an asset that arrived broken, by checking in the core for a runtime, an encoding or a kind of endpoint. They found the cases that this design covers, and many of their tests live on. Together they had two problems:

- To be able to decode everything, the gateway asked for fewer encodings than the client accepts, also for assets.
- Everything that `fetch()` had decoded left Node.js uncompressed, and nobody noticed, because nothing failed.

The lesson: ask first if the gateway has to touch a body at all.
