---
'web-fragments': patch
---

fix(elements): keep loading a fragment after a stylesheet that is removed while it's loading, or never loads

When a fragment that isn't pierced contained a stylesheet that was removed from the DOM before it had loaded, the rest of the fragment's html was never rendered, and the fragment never finished loading:

```html
<script>
	setTimeout(() => document.querySelector('#theme').remove(), 100);
</script>
<link id="theme" rel="stylesheet" href="/slow.css" />
<!-- nothing after this point was rendered if slow.css took longer than 100 ms to load -->
<main>...</main>
```

The same happened when:

- an element around the stylesheet was removed
- the browser doesn't load the stylesheet, because it's `disabled`, has no valid `href`, or has a `type` other than `text/css`, also when a script changed that while the stylesheet was loading
- a script replaced the stylesheet's `onload` or `onerror` while it was loading

The fragment now keeps loading in all of these cases.
