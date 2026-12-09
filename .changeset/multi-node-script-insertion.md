---
'web-fragments': patch
---

fix(elements): run scripts passed to `append()`, `prepend()`, `replaceChildren()`, `replaceWith()`, `before()` and `after()` in the fragment

When fragment code passed more than one node to one of these methods, every script except the last one ran in the host page's window instead of the fragment's. `before()` and `after()` ran all their scripts in the host page. Scripts now run exactly once, in argument order, in the fragment. `replaceChildren()` called without arguments empties the element again: inside a fragment it used to do nothing.
