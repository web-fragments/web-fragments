---
'web-fragments': patch
---

fix(elements): run the scripts of a pierced fragment in document order

In a pierced fragment, scripts didn't wait for the external scripts before them. An inline script that uses a library from a `<script src>` above it ran before the library had loaded, and failed:

```html
<script src="/library.js"></script>
<script>
	library.init(); // ReferenceError: library is not defined
</script>
```

Like in a document, a `<script src>` without `async` or `defer` now runs before the scripts after it, which still download in parallel. `document.readyState` stays `'loading'` until these scripts have run. Fragments that aren't pierced already worked this way.

Legacy `<script for="…" event="…">` elements, which browsers never run, no longer keep a fragment from firing `DOMContentLoaded`, with or without `defer`.
