---
'web-fragments': patch
---

fix(gateway): request a path with repeated slashes from the fragment's endpoint unchanged

`getWebMiddleware` and `getNodeMiddleware` now always keep a fragment's requests on its `endpoint`, whatever their path looks like. We recommend upgrading if a fragment has a catch-all route pattern with `(.*)`:

```ts
gateway.registerFragment({
	fragmentId: 'shop',
	routePatterns: ['/:_(.*)'],
	endpoint: 'https://shop.example.com',
});
```
