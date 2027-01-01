---
'web-fragments': patch
---

fix(gateway): forward the fragment's own headers with `forwardFragmentHeaders`

`forwardFragmentHeaders` copied the listed headers from the page itself, so a pierced page got a second copy of the app shell's values instead of the fragment's. Now `web-fragments/gateway` and `web-fragments/gateway/node`:

- copy the listed headers from the fragment response that is pierced into the page, or from the `onSsrFetchError` response when that is pierced instead;
- don't add a listed header that this response doesn't have (before, an empty header was added);
- forward each of the fragment's `Set-Cookie` headers separately, instead of one header with the cookies joined by commas.

```ts
gateway.registerFragment({
	fragmentId: 'com.example.cart',
	// ...
	// the page now gets the cart fragment's cookies and Server-Timing, next to the app shell's
	forwardFragmentHeaders: ['set-cookie', 'server-timing'],
});
```
