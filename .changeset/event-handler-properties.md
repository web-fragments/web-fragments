---
'web-fragments': patch
---

fix(elements): call the event handlers that a fragment sets on `window`, `document` and `<body>`

Inside a fragment, most handlers that were set as properties of `window` or `document`, or as attributes of `<body>`,
were never called. Now they're called for the same events as on a page of their own:

```html
<body onload="start()">
	<script>
		window.onresize = () => updateLayout();
		document.onclick = (event) => closeMenu(event);
	</script>
</body>
```

`window.onerror` and `window.onunhandledrejection` still get only the fragment's own errors, and not those of the app
shell. A handler of a `<body>` that the fragment creates with `document.createElement('body')` no longer replaces the
one of the app shell's window.
