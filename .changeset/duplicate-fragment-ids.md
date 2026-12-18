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
  each extra element.
- In the browser (`web-fragments`), each extra element stays empty and waits. When the first element is removed, the next
  one shows the fragment and fires `load`, so an app can still replace an element while the old one's exit animation runs.
- If both elements are still in the page after two seconds, the extra one logs an error and dispatches an `error` event:

  ```js
  const fragment = document.querySelector('#sidebar web-fragment');
  fragment.addEventListener('error', (event) => {
  	// Web Fragments: this page contains more than one bound <web-fragment fragment-id="cart">. …
  	console.log(event.message);
  });
  ```

Unbound fragments aren't reported. A page can still contain any number of them with the same `fragment-id`, next to a
bound one or without it. If the page has a bound element, the gateway now leaves the unbound ones alone, instead of
piercing the html for the page's URL into them too:

```html
<web-fragment fragment-id="product-card" src="/product-card?sku=1"></web-fragment>
<web-fragment fragment-id="product-card" src="/product-card?sku=2"></web-fragment>
```

**Migration:** this is a breaking change only for pages that keep two bound elements with the same `fragment-id` at the
same time. Keep one of them and remove the others, or register the fragment a second time under another id, with the
same config, and give the second element that id. Register it after the first one, so that the gateway still pierces
the first one into the page:

```js
// before
gateway.registerFragment({ fragmentId: 'cart', ...cart });

// after
gateway.registerFragment({ fragmentId: 'cart', ...cart });
gateway.registerFragment({ fragmentId: 'cart-sidebar', ...cart, piercing: false });
```

```html
<!-- before -->
<web-fragment fragment-id="cart"></web-fragment>
<web-fragment fragment-id="cart"></web-fragment>

<!-- after -->
<web-fragment fragment-id="cart"></web-fragment>
<web-fragment fragment-id="cart-sidebar"></web-fragment>
```
