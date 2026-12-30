---
'web-fragments': minor
---

feat(gateway): add the `nestedIframeLoadTimeout` option

The `load` event of a pierced fragment waits up to 10 seconds for each nested iframe that is below a script in the fragment's html. Set `nestedIframeLoadTimeout`, in milliseconds, to wait shorter or longer, or to `Infinity` to wait without a limit:

```ts
gateway.registerFragment({
	fragmentId: 'reports',
	// ...
	nestedIframeLoadTimeout: 30_000, // the embedded reports are slow to load
});
```
