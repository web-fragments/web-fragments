---
'web-fragments': minor
---

feat(gateway): route requests by their type with `routes`, and deprecate `routePatterns`

A fragment's own `fetch()` and `XMLHttpRequest` calls now reach the fragment whatever their path, as they would on the fragment's own server. Two fragments on one page can both call `/api/items`, and each reaches its own server. A fragment's files and apis are in its own directory, `/__wf/<fragmentId>/`, so only the pages that show it need a pattern, in the new `routes` option of `registerFragment()` in `web-fragments/gateway`:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.shop',
	endpoint: 'https://shop.example.com',
	// its files and apis are in /__wf/com.example.shop/, which needs no pattern
	routes: { navigations: ['/shop/:_*'] },
});
```

- There's no list for data requests: `<web-fragment>` tags a fragment's `fetch()` and `XMLHttpRequest` calls with the `X-Web-Fragment-Id` header, so the gateway knows which fragment made them without a pattern. Give WebSockets, `EventSource` and `sendBeacon()`, which can't carry a header, urls in the fragment's directory.
- `navigations` patterns match page loads, iframes, and `<web-fragment>` loading the fragment's html. `assets` patterns match everything else: scripts, styles, images, and calls that aren't tagged with a fragment's id, such as a `fetch()` in a Web Worker.
- Files that can't move into the fragment's directory yet can keep their path in `assets`, for example `assets: ['/shop-static/:_*']`.
- `registerFragment()` throws for an `assets` pattern that matches every path, such as `/:_*` (it goes only in `navigations`), and for a config with both `routes` and `routePatterns`.
- Every path of a fragment's server that uses `routes` can now be reached through the gateway, because any client can send the `X-Web-Fragment-Id` header. That's the same as deploying the fragment on its own.
- A pattern in `routes` under another fragment's directory, or under a url that's reserved for Web Fragments, such as `/__wf/_/`, throws too. In `routePatterns`, it still only warns.
- The app shell's answers to `fetch()` and `XMLHttpRequest` calls get `Vary: Sec-Fetch-Dest, X-Web-Fragment-Id`, added to the app's own `Vary`, because a fragment's call to the same url, and a page load of it, can get a different answer. Before, a browser could serve a fragment the app shell's cached response. The app's other answers, such as its images, get no `Vary`, so don't `fetch()` a url from a fragment that the app serves as a file: the browser may answer it with the app's cached file. Use the fragment's directory instead.
- A `fetch()` call or soft navigation whose `X-Web-Fragment-Id` names a fragment that isn't registered gets a `404`, so the `<web-fragment>` fires an `error` event. Register every `fragment-id` that a page uses: to show a fragment twice, reuse its `fragment-id` for an unbound copy, or register the second id too. While any fragment of the gateway uses `routePatterns`, such requests are routed by their path instead, as before, with a warning, so that nothing breaks when you upgrade.
- A fragment's call into another fragment's directory, `/__wf/<other-id>/`, still reaches that fragment, with a warning: fragments should not send requests to each other. It will be a `400` in 1.0. Two registrations with the same `endpoint` are one app, and aren't affected.
- `FragmentGateway#matchRequestToFragment()` takes the type of the request as an optional third parameter.
- A request without a `Sec-Fetch-Dest` header, which browsers don't send to a plain `http:` origin and Safari before 16.4 never sends, now counts as a page load if it's a `GET` or `HEAD` that accepts `text/html`. Before, it counted as an asset, so such a page load got the fragment's raw html instead of the pierced page.

`routePatterns` is deprecated and will be removed in 1.0. It routes as before, and `registerFragment()` logs a warning that links to the migration guide. To migrate, put pages in `navigations`, move the fragment's files into its own directory under an id that starts with your domain, and drop the patterns of files and of api paths that only the fragment calls:

```ts
// before
gateway.registerFragment({
	fragmentId: 'cart',
	routePatterns: ['/shop/:_*', '/_fragment/cart/:_*', '/api/cart/:_*'],
	endpoint,
});
// after: its files and apis are in /__wf/com.example.cart/
gateway.registerFragment({ fragmentId: 'com.example.cart', routes: { navigations: ['/shop/:_*'] }, endpoint });
```

Files that can't move yet can keep their old path in `assets` for a while, for example `assets: ['/_fragment/cart/:_*']`. [Rename a fragment](https://web-fragments.dev/documentation/naming-fragments/#rename-a-fragment) has the steps for changing the id while the files move, also when several apps embed the fragment.

With `routes`, a fragment's calls to urls of the app shell reach the fragment instead. If a fragment relies on such calls, get that data through the fragment's own server. See [Migrating from `routePatterns`](https://web-fragments.dev/documentation/gateway/#migrating-from-routepatterns).
