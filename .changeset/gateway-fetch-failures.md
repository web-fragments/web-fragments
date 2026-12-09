---
'web-fragments': patch
---

fix(gateway): handle failed fragment fetches and request bodies in the Node.js gateway

- `web-fragments/gateway/node`: forwarding a request with a body (POST, PUT, PATCH, DELETE) to a fragment no longer fails with `TypeError: RequestInit: duplex option is required when sending a body`, which left the request hanging and crashed the process with an unhandled rejection.
- `web-fragments/gateway`: when the fragment endpoint can't be reached for an asset, data or soft navigation request, the gateway now calls the fragment's `onSsrFetchError` handler and serves its response (or the default error response), instead of rejecting. Previously only pierced (document) requests used `onSsrFetchError`. Use the request's `sec-fetch-dest` header to tell document requests from others.
