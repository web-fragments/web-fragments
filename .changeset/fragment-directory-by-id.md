---
'web-fragments': minor
---

feat(gateway): route everything under `/__wf/<fragmentId>/` to the fragment with that id

`fetch()`, `XMLHttpRequest` and file requests under `/__wf/<fragmentId>/` now go to the fragment with that id, and on Cloudflare Workers WebSockets do too. You no longer need a route pattern for them, and the patterns of other fragments can't take them. If no fragment is registered with that id, the gateway answers with a `404` instead of passing the request to your app.

A page or file in the directory that's opened by itself, for example with a link to `/__wf/com.example.cart/invoice.pdf`, now comes from the fragment unchanged, instead of being pierced into the app shell.

**Breaking change:** route patterns no longer apply to these directories. If a fragment uses a directory whose name isn't its id, such as `/__wf/com.example.cart/` for the fragment `cart`, use the directory's name as the `fragmentId`, in the gateway's config and in `<web-fragment>`:

```diff
  gateway.registerFragment({
- 	fragmentId: 'cart',
- 	routePatterns: ['/__wf/com.example.cart/:_*', '/shop/:_*'],
+ 	fragmentId: 'com.example.cart',
+ 	routes: { navigations: ['/shop/:_*'] },
```

```diff
- <web-fragment fragment-id="cart"></web-fragment>
+ <web-fragment fragment-id="com.example.cart"></web-fragment>
```

`registerFragment()` warns about route patterns that name the directory of another id. It can't warn about a pattern like `/:_*`, but the `404` names the missing id.

If your app or a second gateway behind this one serves files in a directory under `/__wf/`, they get a `404` too. Register the fragment in the first gateway, or move your app's files to another path.

Files directly in `/__wf/`, and all other paths, work as before.

Because an id is now also the name of a directory, `registerFragment()` checks its syntax: lowercase letters, digits, `-` and `.`, like in a domain name, with at most 63 characters in each part between dots and 253 in total.

```js
gateway.registerFragment({ fragmentId: 'com.example.cart' /* ... */ }); // valid
gateway.registerFragment({ fragmentId: 'shoppingCart' /* ... */ }); // warns, will be an error in 1.0
gateway.registerFragment({ fragmentId: '_cart' /* ... */ }); // throws an error
```

**Breaking change:** an id that doesn't start with a letter or digit is an error, because names such as `/__wf/_/` are reserved for Web Fragments. Rename the fragment in the gateway's config and in `<web-fragment>`.

`registerFragment()` also warns about route patterns for the reserved urls: files directly in `/__wf/`, and everything under `/__wf/_/`.

See https://web-fragments.dev/documentation/gateway#a-fragments-own-directory
