---
'web-fragments': minor
---

feat(elements): let the browser schedule the scripts of a fragment

The scripts of a fragment now run when and in the order in which they'd run if the fragment was a page of its own. The browser decides that itself, in the fragment's hidden iframe, instead of our JavaScript. We test 800 ways to run a script in Chromium, Firefox and WebKit. 74% of them now behave exactly like without Web Fragments in every browser, up from about 40%. [The full list](https://github.com/web-fragments/web-fragments/blob/main/packages/web-fragments/src/elements/reframed/SCRIPT-EXECUTION-COVERAGE.md) also has the ones that don't.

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

- **Content Security Policies** in `iframeHeaders` with nonces, hashes and `'strict-dynamic'`, `integrity` attributes, and Trusted Types.
- **`load` events** that wait for the fragment's scripts, stylesheets, images and same-origin iframes, and scripts that wait for the stylesheets before them.
- `document.currentScript` in every script, `document.scripts`, `document.images` and `document.forms`, `window.event`, import maps after the first module, SVG scripts, and scripts in declarative shadow roots.
- Scripts that come from `Range` methods, templates, or another document run in the fragment instead of the host page.

`writable-dom` isn't a part of the package anymore.

**Upgrading:** most apps have nothing to do. Check these:

- The `load` event of `<web-fragment>`, and of the fragment's window, now also waits for the fragment's `async` scripts. To hide a placeholder earlier, listen for something that the fragment itself signals.
- If the Content Security Policy in a fragment's `iframeHeaders` has a `trusted-types` directive, add the policy of the library to it:

  ```diff
  -"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app"
  +"Content-Security-Policy": "require-trusted-types-for 'script'; trusted-types my-app web-fragments"
  ```

- While a pierced fragment loads, each script that didn't run yet is a hidden `<wf-script>` element in its DOM, so that scripts don't find the scripts after them.
