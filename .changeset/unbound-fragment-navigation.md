---
'web-fragments': patch
---

fix(elements): load the new page in place when an unbound fragment reloads or navigates

An unbound `<web-fragment>`, which has a `src`, went blank when the fragment reloaded or navigated to a page that its own router doesn't handle. Now it loads that page in place, like an `<iframe>`:

```html
<web-fragment fragment-id="payment" src="/payment/card"></web-fragment>
```

```js
// in the payment fragment
location.href = '/payment/success';
// Before: the fragment went blank.
// Now: the fragment shows /payment/success. The page that contains it doesn't navigate.
```

- `location.reload()` loads the fragment's current URL again, not its original `src`, and keeps `history.state` and the state of the Navigation API.
- `history.back()` and `history.forward()` in the fragment also work between its pages.
- `<web-fragment>` fires `load` for every page, so a `load` listener can now run more than once. Add it with `{ once: true }` if it should run only for the first page.
- If the fragment navigates to a page that it doesn't serve, or to another origin, it shows an error, and `<web-fragment>` fires `error`.
