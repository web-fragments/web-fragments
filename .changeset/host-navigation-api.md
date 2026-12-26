---
'web-fragments': patch
---

fix(elements): follow app shell navigations with the Navigation API instead of patching `history`

Bound fragments now learn about navigations in the app shell from the Navigation API's [`currententrychange`](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/currententrychange_event) event. In browsers that support it (Chrome and Edge 102, Firefox 147, Safari 26.2), Web Fragments no longer changes the app shell's `history` object. Older browsers are still supported: there, Web Fragments wraps only `history.pushState()` and `replaceState()`.

This also fixes the `popstate` events that bound fragments get:

- When the app shell calls `history.back()`, `forward()` or `go()`, bound fragments get one `popstate` event, after the location changed. Before, they got an extra one first, while `location` still had the old URL.
- Bound fragments now follow navigations that the app shell intercepts with the Navigation API:

  ```js
  // in the app shell
  navigation.addEventListener('navigate', (event) => {
  	event.intercept({ handler: () => renderRoute(event.destination.url) });
  });

  // bound fragments now get a popstate event for this
  navigation.navigate('/products/42');
  ```
