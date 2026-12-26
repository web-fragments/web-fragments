---
'web-fragments': minor
---

fix(elements): keep a moved fragment alive, and load the fragment again when its `<web-fragment>` is inserted again

A fragment was destroyed whenever its `<web-fragment>` left its place in the document, also when the app only moved the element: when a framework reordered a list, when a drag and drop library moved it, or when the app moved one of its ancestors. The element then still showed what the fragment had rendered, but nothing in it worked anymore, and it stayed like that when it was removed and inserted again.

Now the fragment lives as long as the element is in the document:

- **A move keeps the fragment**, with its state, its timers and its listeners, and a fragment that is still loading goes on loading. A move is anything that has the element back in the document when the code that took it out is done, without an `await` or a callback in between. An `<iframe>` loads again when it's moved; a fragment doesn't.
- **An element that is inserted again loads its fragment again**, and dispatches `load` or `error` again, like an `<iframe>`. While it's not in the document, it's empty. That's also a way to retry a fragment that failed to load.

```js
const fragment = document.querySelector('web-fragment');

// a move: the fragment keeps running, and keeps its state
sidebar.append(fragment);

// not a move: the fragment is destroyed, and loads again a second later
fragment.remove();
setTimeout(() => sidebar.append(fragment), 1000);
```

What to know when you upgrade:

- An element that is moved into another document, such as the one of an `<iframe>`, is empty over there, and loads its fragment again when it's moved back. Its fragment was destroyed before too, but the element kept showing what the fragment had rendered.
- A bound element that fails as a duplicate shows nothing. It could keep showing what its fragment had rendered before.
- The hidden iframe of a removed fragment leaves the document in a microtask after `remove()` returns, and no longer before it returns.
- `<web-fragment-host>`, which is internal, no longer has the `isPortaling` field and the `connectedMoveCallback()` method.
- All `<web-fragment>` elements share one stylesheet for their own styles now. An element used to add a new one each time it was connected.
