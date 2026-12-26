---
'web-fragments': patch
---

fix(gateway): keep the server running when a request can't be turned into a web `Request`

`getNodeMiddleware()` from `web-fragments/gateway/node` now passes the error to the app's error handler when a request to a fragment's route can't be represented as a web `Request`, for example because of its method. Before, the error terminated the Node.js process in Express 4 and Connect apps. No change is needed in your app.
