---
title: 'Shared Location API and History API'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-03-17
---

## Web fragments and browser location and history

One of the user experience benefits of Web Fragments as opposed to other composability patterns and technologies, is the ability of a web fragment provide consistent and intuitive browser navigation experience.

This is achieved by enabling the internal routing of a web fragment to share the browser location and history with the top level application. This is sharing is transparent to the application running as a web fragment, and it works in spite of the fragment running in a separate execution context.

### Bound web fragment

By default, web fragments are bound fragments. We call them bound because their `window.location` and browser history management is bound to that of the top level app.
When a navigation occurs from within a fragment, it is reflected in the browser's address bar and history. Conversely, hitting the browser back and forward buttons will also change the internal route of the fragment.

A bound web-fragment only needs an id, to be embedded.

```html
<web-fragment fragment-id="my-bound-fragment-id" />
```

A bound fragment also follows navigations in the app shell. When the app shell navigates without loading a new page, the fragment's `location` and `history.state` are updated, and the fragment's `window` gets one `popstate` event, so the fragment's router can render the new route:

```js
// in the app shell
history.pushState({}, '', '/products/42');

// in the bound fragment
window.addEventListener('popstate', () => {
	console.log(location.pathname); // "/products/42"
});
```

This works for `history.pushState()` and `replaceState()`, back and forward, hash links, and navigations that use the [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API), such as `navigation.navigate()` with an intercepted `navigate` event.

Web Fragments learns about these navigations from the Navigation API's [`currententrychange`](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/currententrychange_event) event (Chrome and Edge 102, Firefox 147, Safari 26.2) and doesn't change the app shell's `history` object. In older browsers it wraps the app shell's `history.pushState()` and `replaceState()` instead.

### Unbound web-fragment

However, it may be the case that a web fragment may not need to share the location with the hosting shell. You can think of a payment application use-case, where after payment completed, the user is redirected to a new screen that describes the success or failure. You may not want that instance to change the URL of the browser or be accessible via the History API.

To create unbound fragment, you'll need to specify it's initial location via the `src` attribute.

```html
<web-fragment fragment-id="my-unbound-fragment-id" src="/my-unbound-fragment-source" />
```

The `src` should map to a url that matches a `routePatterns` pattern the web fragment's registration.

When an unbound fragment reloads, or navigates to a page that its own router doesn't handle, `<web-fragment>` loads that page in place, like an `<iframe>`:

```js
// in the unbound payment fragment
location.href = '/payment/success';
```

The fragment starts over at `/payment/success` with a new JavaScript context, and can go back with `history.back()`. The page that contains it keeps its URL, and the `src` attribute doesn't change. `<web-fragment>` fires its [`load` event](/documentation/elements/#load-and-error-events) again.

If the fragment navigates to a page that it doesn't serve, such as a page of the app shell or of another origin, it shows an error, and `<web-fragment>` fires `error`.

Links and forms are different from an `<iframe>`: a click on `<a href="/payment/success">` that the fragment's code doesn't handle navigates the whole page.

Please take a look at our official migration demo for an example of bound and unbound web-fragment, where the [catalog](https://github.com/anfibiacreativa/web-fragments-migration-demo/tree/main/packages/micro-frontend-app/nuxt-product-catalog) app is [bound](https://github.com/anfibiacreativa/web-fragments-migration-demo/blob/b6a2d8d18462cc48b738244c4211929c00b2b040/packages/micro-frontend-app/react-shell-app/src/routes/store.tsx#L22) and the [cart](https://github.com/anfibiacreativa/web-fragments-migration-demo/tree/main/packages/micro-frontend-app/qwik-shopping-cart) is [unbound](https://github.com/anfibiacreativa/web-fragments-migration-demo/blob/b6a2d8d18462cc48b738244c4211929c00b2b040/packages/micro-frontend-app/react-shell-app/src/routes/store.tsx#L24)
