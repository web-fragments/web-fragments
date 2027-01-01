---
'web-fragments': minor
---

feat(gateway): warn about fragment ids without a domain

`registerFragment()` now logs a warning for an id without a dot, such as `cart`. Nothing else changes yet, but it will be an error in 1.0.

Fragments from different teams share one page, and two of them can easily be called `cart`. Start the id with a domain that you own, in reverse order, and nobody else has the same one:

```diff
  gateway.registerFragment({
- 	fragmentId: 'cart',
+ 	fragmentId: 'com.example.cart',
```

```diff
- <web-fragment fragment-id="cart"></web-fragment>
+ <web-fragment fragment-id="com.example.cart"></web-fragment>
```

In demos and tests, use `test.cart`.

The warning about two fragments with the same id has a new text, and now says that this will be an error in 1.0 too. As before, the second fragment is ignored.

See https://web-fragments.dev/documentation/naming-fragments for how to pick an id, and how to rename a fragment that several apps embed.
