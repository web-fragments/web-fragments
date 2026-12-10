---
'web-fragments': patch
---

fix(gateway): don't crash when a pierced fragment fails while the app shell response is passed through

On a hard navigation to a pierced route, the gateway starts fetching the fragment while it waits for the app shell. When the app shell response is an error, a redirect or not HTML, the gateway serves it as is, without the fragment. If the fragment fetch then failed, its rejection was left unhandled, which can terminate the Node.js process. The gateway now discards that fragment response (and cancels its body, so the connection to the fragment endpoint is released), in both `web-fragments/gateway` and `web-fragments/gateway/node`. The same applies when the app shell `next()` itself throws.

Thanks to Natalia Venditto (@anfibiacreativa) for finding this.
