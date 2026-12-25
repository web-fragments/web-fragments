---
'web-fragments': patch
---

fix(elements): dispatch `error` when a fetched fragment fails to start

If a fragment's HTML was fetched but the fragment couldn't be set up, for example because the code for `exportNamedIframes` failed to load after a new deploy of the app shell, `<web-fragment>` dispatched neither `load` nor `error`, and the failure surfaced only as an unhandled promise rejection. It now dispatches `error`, so the app can show a fallback:

```js
fragment.addEventListener('error', (event) => {
	showFallback(event.error);
});
```
