---
'web-fragments': patch
---

feat(gateway): log the status of a fragment's error response that the app doesn't handle

When a fragment endpoint answers with an error and the gateway shows its default error message, `web-fragments/gateway` and
`web-fragments/gateway/node` now log the reason, so that you can find it in production too, where the page doesn't show it:

```
WF Gateway: fragment "cart" answered GET /cart with HTTP 500
```

Nothing is logged for a response that the fragment's `onEndpointFetchError` handles.
