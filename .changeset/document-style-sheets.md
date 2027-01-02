---
'web-fragments': patch
---

fix(elements): leave the default styles of Web Fragments out of `document.styleSheets` in fragments

`document.styleSheets` of a fragment started with a style sheet that isn't the fragment's own. Code that changes the first style sheet changed that one instead of its own:

```js
document.styleSheets[0].insertRule('h1 { color: green }'); // now changes the fragment's first style sheet
```

If your fragment skips the first style sheet to work around this, for example with `document.styleSheets[1]`, please remove that.
