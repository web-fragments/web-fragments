---
'web-fragments': patch
---

fix(elements): never run the scripts of a destroyed fragment in the app shell's context

A `<web-fragment>` that was removed from the document, or moved within it, kept the DOM of its fragment, while the fragment itself was destroyed. A script that was inserted into that DOM afterwards ran in the app shell's JavaScript context, with the app shell's `window` and `document`, because the fragment's own context was gone. That happened when the app shell kept the element and inserted it again, when the app shell removed the fragment's hidden iframe itself, and in Safari, which still calls the event listeners of a destroyed fragment:

```js
// inside a fragment: a listener that loads more code on demand
button.addEventListener('click', () => {
	const script = document.createElement('script');
	script.src = '/assets/details.js';
	document.head.append(script);
});
```

Such a script doesn't run anymore, and neither does the code of an `onclick` or another event handler attribute of an element that is inserted there. The nodes of a destroyed fragment also keep the fragment's document as their `ownerDocument`, instead of getting the app shell's.

Moving the element no longer destroys its fragment, so the scripts of a moved fragment run in the fragment's own context, as before the move.
