---
'web-fragments': patch
---

fix(gateway): match fragment routes with search params in the Node.js middleware, and warn about ambiguous fragment ids

- `getNodeMiddleware` from `web-fragments/gateway/node` now matches route patterns with search params (for example `/page?tab=:tab`) and honors the `X-Web-Fragment-Id` header, the same way `getWebMiddleware` from `web-fragments/gateway` already did. Before, such requests were always passed on to the app shell.
- When the `routePatterns` of several fragments match a request, and its `X-Web-Fragment-Id` header names none of them, the gateway now logs a one-time warning. The request is still served by the first fragment registered, as before, but it may be the wrong one: make the route patterns of these fragments not overlap.
