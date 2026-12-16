---
'web-fragments': minor
---

fix(gateway): stream pierced fragments on every runtime

Outside Cloudflare Workers, the gateway read the whole fragment response before it sent the first byte of a pierced
page. This applied to `web-fragments/gateway/node` with Express or Connect, and to `getWebMiddleware` on runtimes such as
Deno or a Service Worker. Now the app shell is sent as soon as the fragment's response headers arrive, and the fragment's
html follows chunk by chunk as the fragment sends it, as it already did on Cloudflare Workers. The gateway uses one code
path on every runtime: the `HTMLRewriter` that is built into Cloudflare Workers and Bun, and an up-to-date WebAssembly
build of the same rewriter elsewhere.

The gateway reads the fragment's response only as fast as the client reads the page, and it cancels the fragment's
response when the client goes away, when the app shell fails while it streams, and when the app shell has no place for
the fragment.

`getNodeMiddleware` (`web-fragments/gateway/node`) treats the app's own response the same way:

- A slow client slows the app down. `response.write()` returns `false` once the gateway's buffer is full, and `'drain'`
  is emitted when there is room again, as for any Node.js response. Before, the gateway buffered everything that the
  app wrote.
- A client that goes away no longer makes `response.write()` throw in an app that writes some more.
- An app that destroys its response midway, as `stream.pipeline()` does when the response body fails, gets its response
  aborted. Before, the client waited forever.

One thing behaves differently: a fragment response that fails partway through its body no longer turns the page into a
500 error, because the page has already started. The gateway aborts the response instead, as a server does when it
fails while streaming: the browser keeps the part of the page that arrived. It doesn't send the rest of the app shell,
because the fragment may have stopped inside a tag or a `<style>` or `<script>` element, which would swallow the
markup that follows. The gateway logs the failure with `console.error`, with the fragment's id, and
`onSsrFetchError` isn't called for it.

The gateway also works in a bundled Node.js server, such as the server of an Angular app, with no extra
configuration. The WebAssembly build of the rewriter is now part of its JavaScript on Node.js and Deno, so there is
no `html_rewriter_bg.wasm` file for the server to find at runtime. It adds about 470 KB to such a server bundle, and
about 4 ms to the first pierced request of a process.

**Upgrading:** if your app lists `htmlrewriter` as an external dependency so that the gateway works in a bundled Node.js
server, remove it. For example, in an Angular app, in `angular.json`:

```diff
-"externalDependencies": ["htmlrewriter"]
```

and in `package.json`, if it's there:

```diff
-"htmlrewriter": "npm:wf-htmlrewriter@0.0.13"
```
