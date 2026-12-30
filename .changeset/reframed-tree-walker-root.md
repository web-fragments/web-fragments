---
'web-fragments': patch
---

fix(elements): make `document.createTreeWalker(document)` and `document.createNodeIterator(document)` traverse the fragment's DOM

Inside a fragment, a `TreeWalker` or `NodeIterator` rooted at `document` used to walk the document of the reframed iframe (the hidden iframe that runs the fragment's scripts) instead of the fragment's DOM. They now walk the fragment's DOM, starting at `document.documentElement`, just as `document.querySelectorAll()` already does:

```js
// inside a fragment
const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
walker.firstChild() === document.documentElement; // true
```

This fixes Qwik 2 fragments, which walk `document` when they start, and failed to resume and to navigate client-side.
