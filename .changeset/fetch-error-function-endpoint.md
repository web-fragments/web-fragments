---
'web-fragments': patch
---

fix(gateway): don't print the source code of a function `endpoint` in the development error page

In `development` mode, the default error for a fragment that can't be fetched shows the fragment's `endpoint`. When the endpoint is a function, it now shows `Endpoint: a fetch function` instead of the function's source code. Gateways that run in a Service Worker also no longer cause an unhandled promise rejection when the response to a redirected fragment request can't be cancelled.
