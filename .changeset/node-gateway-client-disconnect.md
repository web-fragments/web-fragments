---
'web-fragments': patch
---

fix(gateway): don't crash the Node.js gateway when a client disconnects before its response is ready

With `getNodeMiddleware()` from `web-fragments/gateway/node` on Node.js 24 or newer, a client that disconnected while the gateway was still waiting for a fragment or the app shell crashed the process with `ERR_STREAM_UNABLE_TO_PIPE`. The gateway now drops the response for a client that is gone.
