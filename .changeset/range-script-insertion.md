---
'web-fragments': patch
---

fix(elements): run scripts inserted with `range.insertNode()` and `range.surroundContents()` in the fragment

When fragment code inserted a script through a `Range`, the script ran in the host page's window instead of the fragment's, and the globals it created leaked into the host page. Such scripts now run once, in the fragment, like scripts inserted with `append()`:

```js
// in a fragment: the script now runs in the fragment's window
const range = document.createRange();
range.selectNodeContents(container);
range.insertNode(script);
```

This covers ranges from `document.createRange()` and `new Range()`, their clones, and scripts inside an inserted element.
