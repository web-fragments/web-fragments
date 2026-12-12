---
'web-fragments': patch
---

fix(gateway): stream pierced fragments on Node.js and other runtimes without the native HTMLRewriter

Outside Cloudflare Workers, the gateway read the whole fragment response before it sent the first byte of a pierced
page. This applies to `web-fragments/gateway/node` with Express or Connect, and to `getWebMiddleware` on runtimes such as
Deno or a Service Worker. Now the app shell is sent as soon as the fragment's response headers arrive, and the fragment's
html follows chunk by chunk as the fragment sends it, as it already did on Cloudflare Workers.

A fragment response that fails partway through its body no longer turns the page into a 500 error, because the page
has already started. The gateway aborts the response instead, as a server does when it fails while streaming: the
browser keeps the part of the page that arrived. It doesn't send the rest of the app shell, because the fragment may
have stopped inside a tag or a `<style>` or `<script>` element, which would swallow the markup that follows.

The gateway pierces a fragment into the first `<web-fragment>` with a matching `fragment-id` only. A second element
with the same `fragment-id` is left empty.
