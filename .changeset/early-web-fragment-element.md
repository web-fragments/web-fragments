---
'web-fragments': patch
---

fix(elements): show a pierced fragment in a `<web-fragment>` that was inserted before `initializeWebFragments()`

An app can render its elements before it initializes Web Fragments:

```js
const cart = document.createElement('web-fragment');
cart.setAttribute('fragment-id', 'com.example.cart');
document.body.append(cart);

initializeWebFragments();
```

If the gateway had pierced the fragment elsewhere into the page, this failed with `TypeError: portalHost is not a function`, and the fragment stayed outside of its `<web-fragment>`. Now the fragment moves into the element, as it does when the element is inserted later.
