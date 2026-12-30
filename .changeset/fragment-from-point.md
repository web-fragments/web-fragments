---
'web-fragments': patch
---

fix(elements): make `document.elementFromPoint()` and similar functions work in fragments

`elementFromPoint()`, `elementsFromPoint()`, `caretPositionFromPoint()` and `caretRangeFromPoint()` looked in the hidden iframe that runs the fragment's scripts, and found nothing. Drag and drop libraries and text editors depend on them. Now they find the elements and the text of the fragment:

```js
document.addEventListener('pointermove', (event) => {
	document.elementFromPoint(event.clientX, event.clientY); // was null, is now the element under the pointer
});
```

They only return what's in the fragment. `elementFromPoint()` and `elementsFromPoint()` also find elements that are below something of the app shell, like in an iframe. The other two return `null` there.
