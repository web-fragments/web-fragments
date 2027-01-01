---
'web-fragments': minor
---

fix(gateway): drop the `X-Web-Fragment` and `X-Web-Fragment-*` headers of fragment responses

These response headers are reserved for the gateway, which uses them to tell the browser about a fragment. `web-fragments/gateway` and `web-fragments/gateway/node` now drop them from the responses of fragment endpoints and of `onSsrFetchError`, also when they are listed in `forwardFragmentHeaders`, so only the gateway can set them.

**Breaking change:** if a fragment sends a header of its own with such a name, the browser no longer gets it. Rename the header:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	// ...
	forwardFragmentHeaders: ['x-cart-version'], // before: 'x-web-fragment-version'
});
```
