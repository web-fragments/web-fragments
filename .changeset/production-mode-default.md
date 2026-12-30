---
'web-fragments': minor
---

feat(gateway): run the middleware in production mode by default

`getWebMiddleware()` from `web-fragments/gateway` and `getNodeMiddleware()` from `web-fragments/gateway/node` now default to
`mode: 'production'`. Previously they defaulted to `'development'`, so an app that didn't pass `mode` showed its visitors the
fragment's endpoint, the body of its error response or a stack trace when a fragment failed to load. Now they see a generic message.

**Breaking change:** if your app doesn't pass `mode`, opt in to development mode where you develop it, to keep seeing these
details on the page. For example, with Vite:

```diff
-const middleware = getWebMiddleware(gateway);
+const middleware = getWebMiddleware(gateway, { mode: import.meta.env.DEV ? 'development' : 'production' });
```

Or on Node.js, with `NODE_ENV=development` set on your machine:

```diff
-app.use(getNodeMiddleware(gateway));
+app.use(getNodeMiddleware(gateway, { mode: process.env.NODE_ENV === 'development' ? 'development' : 'production' }));
```

Nothing changes for apps that already pass `mode`.
