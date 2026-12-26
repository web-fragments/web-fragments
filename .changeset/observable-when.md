---
'web-fragments': patch
---

fix(elements): deliver the events of `when()` on the window and the document of a fragment

`window.when()` and `document.when()`, which Chromium has, return an [Observable](https://wicg.github.io/observable/#event-target-integration) of events. In a fragment it never got an event of the fragment's elements, such as a click, while `addEventListener()` did.

```js
// in a fragment
document
	.when('click')
	.filter((event) => event.target.matches('button[data-action]'))
	.subscribe((event) => run(event.target.dataset.action)); // never ran
```

Now it gets the same events as a listener that `addEventListener()` adds. `when()` of an element always worked.
