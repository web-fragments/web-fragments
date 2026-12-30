---
'web-fragments': minor
---

feat(gateway): rename iframeHeaders to fragmentRealmHeaders

The headers in this fragment option of the gateway (`web-fragments/gateway`) apply to the fragment realm, the JavaScript realm that the fragment's scripts run in. For example, a `Content-Security-Policy` there applies to these scripts. The old name was easy to misread: a fragment can have iframes in its own content, such as a payment form, and the option never applied to those. That the realm comes from a hidden iframe is an implementation detail, so the new name doesn't mention it.

To migrate, rename the option. Its values, and what it does, stay the same:

```diff
 gateway.registerFragment({
 	fragmentId: 'com.example.cart',
 	// ...
-	iframeHeaders: { 'X-Frame-Options': 'SAMEORIGIN' },
+	fragmentRealmHeaders: { 'X-Frame-Options': 'SAMEORIGIN' },
 });
```

`iframeHeaders` is deprecated. It keeps working until 1.0, and the gateway logs a warning when a fragment is registered with it. If a fragment has both, only `fragmentRealmHeaders` is used.
