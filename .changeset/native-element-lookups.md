---
'web-fragments': patch
---

fix(elements): make `document.getElementsByName()`, `getElementsByTagName()` and `getElementById()` behave like the native functions in fragments

- `getElementsByName()` returned the first element or `null`, and now returns a list. This kept apps with the App Router of Next.js from starting as a fragment (thanks to @yaabed for the report!):

  ```js
  document.getElementsByName('next-route-announcer')[0]; // threw a TypeError if there was no such element
  ```

- `getElementsByTagName()` returned a fixed `NodeList`, and now returns a live `HTMLCollection`. If your fragment calls `forEach()` on the result, which an `HTMLCollection` doesn't have, use `[...document.getElementsByTagName('li')].forEach()` instead. Do that also if your fragment adds `forEach()` to `HTMLCollection.prototype` itself, because that doesn't reach this list.
- `getElementById()` threw an error for ids that contain quotes.
