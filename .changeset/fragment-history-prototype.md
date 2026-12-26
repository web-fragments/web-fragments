---
'web-fragments': patch
---

fix(elements): let a fragment patch `History.prototype`

Libraries that patch `History.prototype` instead of `history`, such as some analytics and session replay tools, now see the navigations of the fragment they run in. Before, their patches were ignored:

```js
const { pushState } = History.prototype;
History.prototype.pushState = function (state, title, url) {
	trackPageView(url);
	return pushState.call(this, state, title, url);
};

history.pushState({}, '', '/next'); // now calls trackPageView('/next')
```

The app shell and other fragments don't see the patch. A bound fragment's `history` is now an object of its own that acts on the app shell's `history`, so properties that the app shell adds to its `history` don't show up in the fragment.

`history.go()` in an unbound fragment now moves through the fragment's own history, like `back()` and `forward()`. Before, it moved the whole page.
