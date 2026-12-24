---
'web-fragments': patch
---

fix(elements): run a script that a fragment inserts empty once its text or `src` is set

A script that a fragment inserted empty ran only when its text was added through an insertion method such as `append()` or `appendChild()`. When the text or the `src` was set afterwards, the script never ran, and there was no error. It now runs once, in the fragment, as soon as it gets its text or `src`, as on a plain page:

```js
const script = document.createElement('script');
document.body.append(script);
script.textContent = 'console.log("hi")'; // logs "hi"
```

This covers `text`, `textContent`, `innerText`, `innerHTML`, the `src` property and `setAttribute('src', …)`.
