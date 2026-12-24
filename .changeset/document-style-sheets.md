---
'web-fragments': patch
---

fix(elements): leave the default styles of Web Fragments out of `document.styleSheets` in fragments

`document.styleSheets` of a fragment started with a style sheet that isn't the fragment's own. Code that changes the first style sheet, as some CSS-in-JS libraries do, changed that one instead of its own:

```js
document.styleSheets[0].insertRule('h1 { color: green }'); // now changes the fragment's first style sheet
```
