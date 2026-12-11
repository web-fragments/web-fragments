---
'web-fragments': patch
---

fix(elements): run a fragment's module and `defer` scripts before its `DOMContentLoaded` event

A fragment's `DOMContentLoaded` event fired as soon as its html was in place, before its module scripts and `defer` scripts had run. A fragment that registers a `DOMContentLoaded` listener in a module script missed the event whenever that script loaded slowly, so the listener never ran. For example, this click handler was never registered:

```html
<button id="party">Party!</button>
<script type="module">
	document.addEventListener('DOMContentLoaded', () => {
		document.querySelector('#party').addEventListener('click', celebrate);
	});
</script>
```

Fragments now load like documents do. Once the fragment's html has been parsed, `document.readyState` becomes `'interactive'`, its module scripts (inline and external) and `defer` scripts run one at a time in document order, and only then does `DOMContentLoaded` fire. This applies to both pierced and fetched fragments. Scripts that a fragment's code inserts, and `async` scripts, still run as soon as they are loaded, and `DOMContentLoaded` doesn't wait for them.
