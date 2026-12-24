---
'web-fragments': patch
---

fix(elements): call `handleEvent()` of listener objects like the browser does

When a fragment added an object with a `handleEvent()` method as a listener on its `window`, `document`, `<html>` or `<body>`, `this` in `handleEvent()` was the event target instead of the object. Two objects of the same class also counted as the same listener, so only the first one was called. Both now work as in a standalone page:

```js
class ShortcutListener {
	constructor(key, action) {
		this.key = key;
		this.action = action;
	}
	handleEvent(event) {
		if (event.key === this.key) this.action();
	}
}

window.addEventListener('keydown', new ShortcutListener('s', save));
window.addEventListener('keydown', new ShortcutListener('p', print));
```
