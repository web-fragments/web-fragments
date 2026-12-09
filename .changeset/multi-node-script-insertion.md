---
'web-fragments': patch
---

fix(elements): run scripts passed to `append()`, `prepend()`, `replaceChildren()`, `replaceWith()`, `before()` and `after()` in the fragment

When fragment code passed more than one node to one of these methods, every script except the last one ran in the host page's window instead of the fragment's. `before()` and `after()` ran all their scripts in the host page, and so did `before()`, `after()` and `replaceWith()` on text and comment nodes. Scripts now run exactly once, in argument order, in the fragment:

```js
// in a fragment: both scripts now run in the fragment's window, first `setup`, then `widget`
container.append(setup, widget);
```

Two more fixes:

- `replaceChildren()` called without arguments empties the element again. Inside a fragment it used to do nothing.
- Passing strings to these methods, such as `container.append('Hello ', name)`, no longer logs a warning that they aren't supported.
