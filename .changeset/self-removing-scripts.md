---
'web-fragments': patch
---

fix(elements): keep loading a fragment after an external script removes itself

When a fragment that isn't pierced contained an external script that removed itself from the DOM, the rest of the fragment's html was never rendered, and the fragment never finished loading:

```html
<script src="/setup.js"></script>
<!-- nothing after this point was rendered if setup.js runs document.currentScript.remove() -->
<main>...</main>
```

The fragment now keeps loading.
