---
'web-fragments': patch
---

`getNodeMiddleware` no longer terminates the Node.js process when a fragment response body errors midway

When the fragment server dropped the connection halfway through a response, or a fetcher returned a body stream that failed, the error surfaced as an unhandled `'error'` event and the whole gateway process exited. The failing request's response is now aborted and the gateway keeps serving other requests, and the error is logged with `console.error`.

When a client disconnects before a fragment response has been fully sent, the gateway now also cancels the fragment response body, so the fragment endpoint is no longer read to the end for nobody.
