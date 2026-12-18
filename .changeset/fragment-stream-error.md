---
'web-fragments': patch
---

fix(elements): report a fragment response that fails midway with the `error` event

When the response to a fragment's fetch failed after it had started, for example because the connection was lost, or because Firefox cancelled it when the page navigated away, the failure surfaced as an unhandled promise rejection in the host page (`TypeError: Error in input stream` in Firefox, `TypeError: network error` in Chrome). Error monitoring reported it as an uncaught error, and the `<web-fragment>` element dispatched no `error` event.

The element now dispatches its `error` event in this case too, like it does when the fetch fails before the response arrives. The original error is the `cause`:

```js
fragment.addEventListener('error', (event) => {
	console.log(event.error.message); // "Failed to stream fragment from /recommendations"
	console.log(event.error.cause); // TypeError: network error
});
```

What was streamed before the failure stays in the fragment.
