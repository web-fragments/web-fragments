---
'web-fragments': patch
---

fix(elements): give fragment nodes the right `ownerDocument` and `getRootNode()` whichever window reaches them first

In Chromium, a node's JavaScript object is created by the window whose code reaches the node first. When fragment code first reached a node through its own `MutationObserver` or `IntersectionObserver` callback, the node didn't get Web Fragments' DOM patches: `node.ownerDocument` returned the app shell's document instead of the fragment's `document`, and `node.getRootNode()` returned the shadow root instead of `document`.

```js
// inside a fragment
new MutationObserver(([record]) => {
	record.addedNodes[0].ownerDocument === document; // now true, was false
}).observe(container, { childList: true });
container.innerHTML = '<p>new</p>';
```

This fixes client-side navigation in pierced Qwik 1 fragments, which sometimes failed with `Code(10)` and fell back to a full page load.
