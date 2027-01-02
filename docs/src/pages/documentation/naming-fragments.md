---
title: 'Naming fragments'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2027-01-01
---

## Pick a fragment id

A fragment id is a domain that you own, in reverse order, followed by the fragment's name, like the name of a Java package:

```js
gateway.registerFragment({
	fragmentId: 'com.example.checkout.cart',
	routes: { navigations: ['/checkout/:_*'] },
	endpoint: 'https://cart.example.com',
});
```

```html
<web-fragment fragment-id="com.example.checkout.cart"></web-fragment>
```

The id is also the name of [the fragment's own directory](/documentation/gateway#a-fragments-own-directory), `/__wf/com.example.checkout.cart/`. All fragments on a page share the page's origin, so an id has to be unique across all the teams that build fragments for it. Nobody else owns your domain, so nobody else picks the same id, and you don't need a central list of names.

## Syntax

- An id has only lowercase letters, digits, `-` and `.`.
- Each part between dots starts and ends with a letter or digit, and has at most 63 characters.
- The whole id has at most 253 characters.
- It starts with a domain, so it has at least one dot.

`registerFragment()` throws an error if an id doesn't start with a letter or digit, and warns if it breaks another of these rules. In 1.0, these warnings will be errors, so [rename](#rename-a-fragment) fragments with an id such as `cart` before you upgrade.

## Choose a name that lasts

The id ends up in the build of the fragment and in every app that embeds it, so changing it later takes some coordination.

- **Use a domain that you own, not the one that hosts the fragment.** The `endpoint` says where the fragment runs. It can move to another server and keep its id.
- **Name it after the product area, not the team.** `com.example.checkout.cart` still makes sense after a reorganization, `com.example.team-falcon.cart` doesn't.
- **Leave out versions and environments.** Staging and production have different endpoints and the same id.
- **In a large organization, give each group its own prefix.** If the payments group owns `com.example.payments`, other groups don't name fragments there.

If you don't have a domain:

| For                   | Use                       | Example                     |
| --------------------- | ------------------------- | --------------------------- |
| demos and tests       | `test.<name>`             | `test.cart`                 |
| documentation         | `com.example.<name>`      | `com.example.checkout.cart` |
| open source on GitHub | `io.github.<user>.<name>` | `io.github.mona.weather`    |

`.test` and `example.com` are [reserved](https://www.rfc-editor.org/rfc/rfc2606), so they're never someone's real domain. Don't use `.local`, which is reserved for [finding devices on a local network](https://www.rfc-editor.org/rfc/rfc6762). Rename a `test.` fragment before other teams embed it.

## Build the fragment into its directory

The gateway passes the path on unchanged, so the fragment's server has to serve its files in the same directory. With Vite, for example, set `assetsDir`, and keep the default `base`:

```js
// vite.config.js
export default {
	build: { assetsDir: '__wf/com.example.checkout.cart/assets' },
};
```

Vite copies the files in `public/` to the root of the build, outside of this directory. Import images from `src/` instead, or put such files in `public/__wf/com.example.checkout.cart/`.

Use the same directory for the fragment's APIs:

```js
await fetch('/__wf/com.example.checkout.cart/api/items');
```

## Rename a fragment

If you can deploy the fragment and the only app that embeds it at the same moment, change the id in the fragment's build, the gateway and `<web-fragment>` together. Pages that are still open then can't load more files from the old directory.

Otherwise, rename it in steps. If several apps embed the fragment, they can move one at a time. The gateway answers with a `404` for a directory whose id it doesn't know, so every app has to know the new id before the fragment uses it:

1. In each app, register the fragment under the new id, and use that id in `<web-fragment>`. Keep the old id registered without routes, because the fragment's files are still in its directory:

   ```js
   const endpoint = 'https://cart.example.com';

   gateway.registerFragment({
   	fragmentId: 'com.example.checkout.cart',
   	routes: { navigations: ['/checkout/:_*'] },
   	endpoint,
   });
   gateway.registerFragment({ fragmentId: 'com.example.cart', endpoint });
   ```

2. Once every app has both ids, build the fragment into the new directory. Serve the old directory for a while too, for pages that are still open.
3. Remove the old id from each app, and the old directory from the fragment.

If the old files aren't under `/__wf/`, for example in `/assets/cart/`, list their path in the `assets` of the new id in step 1, instead of registering the old id.
