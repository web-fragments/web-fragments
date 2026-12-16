---
'web-fragments': minor
---

fix: report a page that contains the same fragment more than once

A fragment can be on a page only once: the gateway and the browser tell fragments apart by their id. A page with two
`<web-fragment>` elements with the same `fragment-id` used to fail in ways that were hard to trace. On Cloudflare
Workers the connection was reset partway through the page. Elsewhere the gateway pierced the fragment's html twice, and
the browser ran two copies of the fragment under one id.

Now only the first element shows the fragment, and the mistake is reported:

- The gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) pierces the fragment into the first element,
  and logs an error that names the fragment and the page. In development mode it also shows the error inside each extra
  element.
- In the browser (`web-fragments`), each extra element stays empty and waits. When the first element is removed, the next
  one shows the fragment and fires `load`, so an app can still replace an element while the old one's exit animation runs.
- If both elements are still in the page after two seconds, the extra one logs an error and dispatches an `error` event:

  ```js
  const fragment = document.querySelector('#sidebar web-fragment');
  fragment.addEventListener('error', (event) => {
  	// Web Fragments: this page contains more than one <web-fragment fragment-id="cart">. …
  	console.log(event.message);
  });
  ```

**Migration:** this is a breaking change only for pages that have two elements with the same `fragment-id` at the same
time. Keep one of them and remove the others. Showing a fragment more than once on a page isn't supported yet, follow
[#413](https://github.com/web-fragments/web-fragments/issues/413) for progress.
