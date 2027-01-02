---
'web-fragments': patch
---

fix(elements): make `document.forms`, `images`, `links`, `scripts`, `anchors`, `embeds`, `plugins` and `dir` describe the fragment

They described the empty document of the hidden iframe, so all of these lists were empty in a fragment:

```js
document.forms[0]; // was undefined, is now the first form of the fragment
document.dir = 'rtl'; // had no effect, now changes the direction of the fragment
```

`document.title` now also collapses whitespace, is an empty string if the fragment has no `<title>` (it was `'[reframed document]'`), and creates the element when you set it.
