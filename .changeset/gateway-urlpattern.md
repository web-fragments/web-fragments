---
'web-fragments': minor
---

refactor(gateway): match route patterns with the native `URLPattern` API instead of path-to-regexp

`web-fragments/gateway` now matches route patterns with [`URLPattern`](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API), the web platform's built-in URL matcher, whose syntax is based on path-to-regexp 6. Common patterns, such as `/cart`, `/cart/:_*`, `/products/:id` and `(.*)`, match the same request paths as before: still case-insensitively and with or without a trailing slash. A `*` wildcard (`/api/*`), which path-to-regexp 6 rejected, now works too.

The gateway no longer bundles a URL matcher: Node.js 24+, Cloudflare Workers, Deno and Bun use their built-in `URLPattern`.

**Breaking: some less common patterns require special care.** They have to be written slightly differently now. `registerFragment()` throws an error for them that names the fragment and the pattern, and says what to change.

Most of them need it to keep your gateway fast and available: a crafted request path could make them so slow to match that it slows down or stalls the gateway, which is a denial-of-service (DoS) attack, like [CVE-2024-45296](https://github.com/advisories/GHSA-9wv6-86v2-598j) in path-to-regexp. The others aren't about performance: `URLPattern` either throws an error for them, or would match more paths than before.

| Requires special care                                                            | Example                                            | Write it as                                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Several parameters in a path segment that can match any text**<br>Slow         | `/:from-:to`<br>`/:name.:ext`                      | `/:from([^\\/\\-]+)-:to`<br>`/:name([^\\/.]+).:ext`                                  |
| **Several parts that match any number of path segments**<br>Slow                 | `/:_*/cart/:_*`<br>`/(.*)/cart/(.*)`<br>`/:a+/:b*` | `/cart/:_*` and `/:path(.+\\/cart\|.+\\/cart\\/.+)`<br>`/(.*\\/cart\\/.*)`<br>`/:a+` |
| **Parameters without text between them**<br>Slow                                 | `/:year{:month}`                                   | one parameter: `/:date`                                                              |
| **Repeating only a part of a path segment**<br>Slow                              | `/cart{-:id}*`                                     | two patterns: `/cart` and `/cart-:id`                                                |
| **Repeating a custom regular expression**<br>Can be slow                         | `/:tab(all\|new)*`                                 | one pattern per depth, like `/` and `/:tab(all\|new)`                                |
| **A parameter name that's used twice**<br>Throws an error                        | `/:id/to/:id`                                      | `/:id/to/:id2`                                                                       |
| **`/` or `-` that isn't escaped in `[...]`**<br>Throws an error                  | `/:name([^/]+)`<br>`/:name([a-z-]+)`               | `/:name([^\\/]+)`<br>`/:name([a-z\\-]+)`                                             |
| **Just dots before a parameter**<br>Matches more paths                           | `/.:name`                                          | `/:name(\\.[^\\/]+)`                                                                 |
| **`$` or an accented letter right after a parameter name**<br>Matches more paths | `/:price$`                                         | `/:price\\$`                                                                         |

For example, if you have several parameters in a path segment:

```diff
- routePatterns: ['/flights/:from-:to'],
+ routes: { navigations: ['/flights/:from([^\\/\\-]+)-:to'] },
```

The backslashes in the table are doubled, like in a JavaScript string. See [Route patterns](https://web-fragments.dev/documentation/gateway#route-patterns) for details.

In custom regular expressions for search params, the value is now percent-encoded. For example, to allow spaces in `/search?q=:term([\\w ]*)`, change it to `/search?q=:term([\\w%]*)`.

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

Without it, the gateway middleware logs an error that says to install it when it's created, and requests fail with the same error (in Express and Connect, it's passed to the error handler). If you call `FragmentGateway#matchRequestToFragment()` directly instead of using the middleware, `import 'urlpattern-polyfill';` before matching. You can remove the polyfill once you're on Node.js 24 or newer.
