---
'web-fragments': patch
---

fix(elements): `removeEventListener()` on a fragment's `document`, `<html>` or `<body>` removes the listener completely

A fragment's listener on its `document`, `<html>` or `<body>` also receives events that target the host page's matching element, such as a `keydown` while nothing is focused. After `removeEventListener()`, the listener kept receiving those events.

```js
// inside a fragment
document.addEventListener('keydown', onKeydown);
document.removeEventListener('keydown', onKeydown);
// a keydown on the host page's <body> no longer calls onKeydown
```
