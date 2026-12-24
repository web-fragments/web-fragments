---
'web-fragments': patch
---

fix(elements): make the elements of a fragment available as global variables

Browsers make every element with an `id` a global variable, and also embeds, forms, images and objects with a `name`. Now that works in fragments too, instead of throwing a `ReferenceError`:

```html
<div id="cart"></div>
<script>
	cart.append('Your cart is empty');
</script>
```

As on any page, variables of the fragment win over elements with the same name. The app shell doesn't see these variables.
