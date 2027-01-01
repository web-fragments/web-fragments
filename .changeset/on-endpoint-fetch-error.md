---
'web-fragments': minor
---

feat(gateway): rename onSsrFetchError to onEndpointFetchError

The gateway (`web-fragments/gateway`) calls this handler when a request to the fragment's `endpoint` fails, and not only during SSR: also when the endpoint can't be reached for an asset, data or soft navigation request. The new name says so, and matches the `endpoint` option.

To migrate, rename the option. The handler's parameters, its return value and when it's called stay the same:

```diff
 gateway.registerFragment({
 	fragmentId: 'com.example.cart',
 	// ...
-	onSsrFetchError: () => ({ response: new Response('<p>The cart is unavailable.</p>') }),
+	onEndpointFetchError: () => ({ response: new Response('<p>The cart is unavailable.</p>') }),
 });
```

`onSsrFetchError` is deprecated. It keeps working until 1.0, and the gateway logs a warning when a fragment is registered with it. If a fragment has both, `onEndpointFetchError` is used.
