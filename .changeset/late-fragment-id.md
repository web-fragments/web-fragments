---
'web-fragments': patch
---

fix(elements): let `<web-fragment>` wait for a `fragment-id` that is set after the element is inserted

`<web-fragment>` read its `fragment-id` only when it was inserted into the document, and threw "The <web-fragment> is missing fragment-id attribute!" if it wasn't set yet. Frameworks insert an element before they set its bound attributes, so a dynamic fragment id, such as Angular's `[attr.fragment-id]`, didn't work. Like an `<iframe>`'s `src`, `fragment-id` can now be set after insertion, and the element waits for it:

```js
const fragment = document.createElement('web-fragment');
slot.append(fragment);
fragment.setAttribute('fragment-id', 'com.example.recommendations'); // loads the fragment now
```

If you set `fragment-id` after inserting the element, set `src` in the same task. If the element already has its `fragment-id` when you insert it, set `src` before inserting it. Once the element is in the document with a `fragment-id`, changing its `fragment-id` is ignored with a console warning, as before but no longer silently: insert a new `<web-fragment>` to show another fragment.
