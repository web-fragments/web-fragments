---
'web-fragments': minor
---

refactor(gateway): match `routePatterns` with the native `URLPattern` API instead of path-to-regexp

`web-fragments/gateway` now matches route patterns with [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API), the web platform's built-in URL matcher, whose syntax is based on path-to-regexp 6. Existing `routePatterns` keep matching the same request paths: patterns still match case-insensitively and with or without a trailing slash. Patterns that path-to-regexp 6 rejected but `URLPattern` accepts, such as a bare `*` wildcard (`/api/*`), now work too.

The gateway no longer bundles a URL matcher, so it's smaller: Node.js 24+, Cloudflare Workers, Deno and Bun use their built-in `URLPattern`.

**Node.js 22:** Node.js 22 has no `URLPattern`, so there the gateway loads [`urlpattern-polyfill`](https://www.npmjs.com/package/urlpattern-polyfill), a new optional peer dependency. If your gateway runs on Node.js 22, install it; no code changes are needed:

```diff
  "dependencies": {
+   "urlpattern-polyfill": "^10.1.0",
    "web-fragments": "..."
  }
```

```sh
npm install urlpattern-polyfill
```

Without it, requests to the gateway middleware on Node.js 22 fail with an error that says to install it. If you call `FragmentGateway#matchRequestToFragment()` directly instead of using the middleware, `import 'urlpattern-polyfill';` before matching. You can remove the polyfill once you're on Node.js 24 or newer.
