---
'web-fragments': patch
---

fix(elements): keep the promises of `navigation.navigate()` and `navigation.reload()` pending while a fragment leaves its page

When a fragment used the Navigation API to go to a page that its own router doesn't handle, the promises rejected with an `AbortError`, even though the navigation went ahead:

```js
// in the cart fragment, whose router doesn't handle /checkout
try {
	await navigation.navigate('/checkout').finished;
} catch (error) {
	// Before: ran with an AbortError, so the app could show "navigation failed" while the browser opened /checkout.
	// Now: doesn't run, like on any other page.
	showError(error);
}
```

Now `committed` and `finished` do the same as on a page without Web Fragments: they stay pending until the page is gone, and still reject when something really stops the navigation, such as `event.preventDefault()` in the fragment's own `navigate` listener.
