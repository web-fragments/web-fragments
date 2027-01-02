---
'web-fragments': minor
---

feat(elements): let the browser schedule the scripts of a fragment

The scripts of a fragment now run when and in the order in which they'd run if the fragment was a page of its own. The browser decides that itself, in the fragment's hidden iframe, instead of our JavaScript. We test more than 800 ways to run a script in Chromium, Firefox and WebKit. 74% of them now behave exactly like without Web Fragments in every browser, up from about 40%. [The full list](https://github.com/web-fragments/web-fragments/blob/main/packages/web-fragments/src/elements/reframed/SCRIPT-EXECUTION-COVERAGE.md) also has the ones that don't.

What works now:

- **`document.write()`**, `document.writeln()`, `document.open()` and `document.close()`, for example in tags of ads and analytics:

  ```html
  <script>
  	document.write('<script src="/legacy-widget.js"><\/script>');
  </script>
  <script>
  	widget.init(); // runs after legacy-widget.js
  </script>
  ```

- **Handler attributes and `javascript:` links** run in the fragment instead of the host page:

  ```html
  <button onclick="addToCart(this.dataset.id)" data-id="42">Add to cart</button>
  ```

  Two kinds still run in the host page: attributes that a script sets on an element that isn't in the document yet, and `onload` or `onerror` attributes in the HTML of a pierced fragment if the event fires before the library starts.

- **Content Security Policies** in `fragmentRealmHeaders` with nonces, hashes and `'strict-dynamic'`, `integrity` attributes, and Trusted Types.
- **`load` events** that wait for the fragment's scripts, stylesheets, images and same-origin iframes, and scripts that wait for the stylesheets before them.
- `document.currentScript` in every script, `document.scripts`, `document.images` and `document.forms`, `window.event`, import maps after the first module, SVG scripts, and scripts in declarative shadow roots.
- Scripts that come from `Range` methods, templates, or another document run in the fragment instead of the host page.
- **An app shell can start Web Fragments before the page has arrived.** The scripts of a pierced fragment run as they arrive, and its `DOMContentLoaded` and `load` events wait for the rest of its HTML. Before, scripts that arrived after the start never ran, and a fragment that arrived after it was requested twice, or ran twice:

  ```html
  <!-- in the app shell -->
  <script type="module" async>
  	import { initializeWebFragments } from 'web-fragments';
  	initializeWebFragments();
  </script>
  ```

- **Events of the fragment's own window:** a fragment gets the `message` events of what it posts to itself and of the answers to its messages, the `error` and `unhandledrejection` events of its own code, and `storage` events for what other documents store, such as the app shell:

  ```js
  // in a fragment
  window.addEventListener('unhandledrejection', (event) => report(event.reason));
  window.addEventListener('storage', (event) => {
  	if (event.key === 'theme') applyTheme(event.newValue);
  });
  ```

- A listener that a fragment adds to its `window` or `document` with `{ once: true }` runs once. It could run twice: for an event in the fragment, and for one in the app shell.

`writable-dom` isn't a part of the package anymore.

**Upgrading:** most apps have nothing to do. Check these:

- The `load` event of `<web-fragment>`, and of the fragment's window, now also waits for the fragment's `async` scripts. To hide a placeholder earlier, listen for something that the fragment itself signals.
- If the Content Security Policy in a fragment's `fragmentRealmHeaders` has a `trusted-types` directive, add the policy of the library to it:

  ```diff
  -"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app"
  +"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app web-fragments"
  ```

- A fragment's `error` and `unhandledrejection` listeners, `window.onerror` and `window.onunhandledrejection` now get the errors of the fragment's own code, like those of a page in an iframe. They no longer get the errors of the app shell's code. To report those too, listen in the app shell.
- The app shell's `error` listeners and `window.onerror` no longer get what a fragment's listeners of `window` and `document` throw, such as a `keydown` or `resize` listener. Like every other error of the fragment's code, it now goes to the fragment's own `error` listeners.
- A fragment's `storage` listeners no longer get an event for what the fragment itself stores, like those of every page. They now get one for what the app shell or another fragment stores.
- Update the gateway together with the elements. The gateway now ends the HTML of a pierced fragment with an empty `<wf-end hidden>` element, which the library removes, and renames the `async` attribute of inline scripts to `data-script-async` until they run. With an older gateway, a pierced fragment that is still arriving is complete only once the whole page is. The gateway also adds a `data-wf-pierced` attribute with the fragment's id to the `<style>` that it puts at the start of the page's `<head>`, so that a `<web-fragment>` waits for a pierced fragment that is still on its way.
- While a pierced fragment loads, each script that didn't run yet is a hidden `<wf-script>` element in its DOM, so that scripts don't find the scripts after them.
