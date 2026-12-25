---
'web-fragments': patch
---

fix(gateway): call `onSsrFetchError` for error responses to soft navigations

When a fragment endpoint answers a soft navigation of `<web-fragment>` with a 4xx or 5xx status, the gateway now calls the
fragment's `onSsrFetchError` and serves its response, like it does on a pierced page. Previously the endpoint's response
went to the browser unchanged, so an error template was only shown on a full page load.

```ts
gateway.registerFragment({
	fragmentId: 'cart',
	// ...
	// now also shown when a soft navigation within the fragment fails
	onSsrFetchError: () => ({
		response: new Response('<p>The cart is unavailable.</p>', { headers: { 'content-type': 'text/html' } }),
	}),
});
```

Nothing changes for fragments without an `onSsrFetchError`, for assets, and for the requests that a fragment makes itself:
they still get the endpoint's response with its real status.
