---
'web-fragments': minor
---

feat(gateway): report in a `Server-Timing` header how long the app shell and the fragment took

When a page with a pierced fragment is slow, the browser's devtools now show why, in the Network panel. `getWebMiddleware` from `web-fragments/gateway` and `getNodeMiddleware` from `web-fragments/gateway/node` add the standard header in development mode:

```http
Server-Timing: wf-shell;dur=84, wf-fragment;dur=412;desc="com.example.cart", wf-wait;dur=328;desc="com.example.cart"
```

`wf-wait` is how long the page waited for the fragment after the app shell was ready. `wf-endpoint` is the time of an endpoint function, and `wf-fallback` shows that the fragment failed.

Production mode doesn't send the header, because every visitor can see it. To collect the times of real visitors, turn it on with the new `serverTiming` option:

```ts
getWebMiddleware(gateway, { serverTiming: true });
```
