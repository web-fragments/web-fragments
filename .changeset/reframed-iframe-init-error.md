---
'web-fragments': patch
---

fix(elements): say which fragment failed to load, and why

The error that `<web-fragment>` throws when it can't set up the fragment realm, the JavaScript realm for the fragment's scripts, now starts with that and names the fragment. The hidden iframe that provides the realm is now called the reframed iframe, so that it isn't mistaken for an iframe in the fragment's own content. If your error reporting matches this message, update it:

```diff
-Reframed IFrame init error!
-IFrame loaded unexpected content for https://example.com/cart!
+Fragment realm init error!
+Loading fragment "com.example.cart" failed. The reframed iframe loaded unexpected content for https://example.com/cart!
```
