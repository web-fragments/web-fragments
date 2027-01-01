---
'web-fragments': minor
---

fix: report a page that contains the same bound fragment more than once

A bound fragment (a `<web-fragment>` without `src`) shares the page's location, so it can be on a page only once. A page
with two bound elements with the same `fragment-id` used to fail in ways that were hard to trace. On Cloudflare Workers
the connection was reset partway through the page. Elsewhere the gateway pierced the fragment's html twice.

Now only the first bound element shows the fragment, and the mistake is reported:

- The gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) pierces the fragment into the first bound
  element, and logs an error that names the fragment and the page. In development mode it also shows the error inside
  each extra element. It logs the error once for each page, not on every request.
- In the browser (`web-fragments`), each extra element fails to load: it logs an error and dispatches an `error` event.
  Like any element that failed to load, it doesn't load later on, even if the first element is removed:

  ```js
  const fragment = document.querySelector('#sidebar web-fragment');
  fragment.addEventListener('error', (event) => {
  	// Web Fragments: this page contains more than one bound <web-fragment fragment-id="com.example.cart">. …
  	console.log(event.message);
  });
  ```

- An app can still replace an element with a new one with the same `fragment-id`, if it removes the old one in the same
  task. If the old one stays in the page for longer, for example while an exit animation runs, the new one fails. Tell
  us about your use case in #443.

Unbound fragments aren't reported. A page can still contain any number of them with the same `fragment-id`, next to a
bound one or without it. If the page has a bound element, the gateway now leaves the unbound ones alone, instead of
piercing the html for the page's URL into them too:

```html
<web-fragment fragment-id="com.example.product-card" src="/product-card?sku=1"></web-fragment>
<web-fragment fragment-id="com.example.product-card" src="/product-card?sku=2"></web-fragment>
```

The gateway also no longer pierces a fragment into a `<web-fragment>` inside a `<template>`, which isn't part of the page
until the app clones it. A declarative shadow root (`<template shadowrootmode="open">`) is part of the page, so an element
inside it is still pierced.

**Migration:** this is a breaking change only for pages that keep two bound elements with the same `fragment-id` at the
same time. Keep one of them and remove the others, or register the fragment a second time under another id, with the
same config, and give the second element that id. Register it after the first one, so that the gateway still pierces
the first one into the page:

```js
// before
gateway.registerFragment({ fragmentId: 'com.example.cart', ...cart });

// after
gateway.registerFragment({ fragmentId: 'com.example.cart', ...cart });
gateway.registerFragment({ fragmentId: 'com.example.cart-sidebar', ...cart, piercing: false });
```

```html
<!-- before -->
<web-fragment fragment-id="com.example.cart"></web-fragment>
<web-fragment fragment-id="com.example.cart"></web-fragment>

<!-- after -->
<web-fragment fragment-id="com.example.cart"></web-fragment>
<web-fragment fragment-id="com.example.cart-sidebar"></web-fragment>
```
