---
'web-fragments': patch
---

fix(elements): let the app shell wrap `history` methods while bound fragments are on the page

Code in the app shell that wraps `history.pushState`, `replaceState`, `back`, `forward` or `go` by assigning to them now works the same as on a page without Web Fragments. Before, once the first bound fragment initialized, such an assignment was silently ignored, so routers like Qwik Router (QwikCity), analytics and session replay tools never saw navigations if they set up their wrapper after Web Fragments did. The bound fragments still learn about every navigation, as long as the wrapper calls the function it replaced:

```js
const pushState = history.pushState;
history.pushState = (state, title, url) => {
	trackPageView(url);
	return pushState.call(history, state, title, url);
};
```
