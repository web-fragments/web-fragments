---
'web-fragments': patch
---

fix(elements): report a fragment response that fails midway with the `error` event

When the response to a fragment's fetch failed after it had started, for example because the connection was lost, or because Firefox cancelled it when the page navigated away, the `<web-fragment>` element dispatched `load` and no `error`, as if the truncated fragment had loaded successfully. The failure itself surfaced only as an unhandled promise rejection in the host page (`TypeError: network error` in Chrome, `TypeError: Error in input stream` in Firefox, `TypeError: Load failed` in Safari).

The element now dispatches `error` instead of `load` in this case, like it does when the fetch fails before the response arrives, and nothing is left unhandled. The original error is the `cause`:

```js
fragment.addEventListener('error', (event) => {
	console.log(event.error.message); // "Failed to stream fragment from /recommendations"
	console.log(event.error.cause); // TypeError: network error
});
```

What was streamed before the failure stays in the fragment. If your app hides a fragment when its `error` event fires, for example to show a fallback, it now also hides a truncated fragment that it used to show.
