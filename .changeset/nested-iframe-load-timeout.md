---
'web-fragments': minor
---

feat(gateway): add the `nestedIframeLoadTimeout` option

The `load` event of a fragment waits up to 10 seconds for each nested iframe (an `<iframe>` in the fragment's own html) that is still loading. Set `nestedIframeLoadTimeout`, in milliseconds, to wait shorter or longer, or to `Infinity` to wait without a limit:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.reports',
	// ...
	nestedIframeLoadTimeout: 30_000, // the embedded reports are slow to load
});
```
