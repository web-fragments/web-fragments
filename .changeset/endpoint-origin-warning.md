---
'web-fragments': minor
---

feat(gateway): warn when a fragment's `endpoint` is not an origin

The gateway only uses the origin of a string `endpoint`, and silently ignored a path, query or hash in it.
`registerFragment()` now logs a warning for an `endpoint` that isn't an `http:` or `https:` origin, or that is
`undefined`, for example because an environment variable isn't set. This will be an error in 1.0.

```ts
// before: logs a warning, `/apps/cart/` has never been used
endpoint: 'https://shop.example.com/apps/cart/';

// after: the gateway adds the path and query of each request
endpoint: 'https://shop.example.com';
```

To send requests to a different path, use an endpoint function.
