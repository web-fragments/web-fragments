---
'web-fragments': patch
---

fix(elements): support the `is` option of `document.createElement()` and `document.createElementNS()`

Inside a fragment, these methods ignored the fragment's definition of a customized built-in element and returned a plain element. They now use it, in browsers that support customized built-in elements (Safari doesn't):

```js
// inside a fragment
customElements.define('my-button', class MyButton extends HTMLButtonElement {}, { extends: 'button' });
document.createElement('button', { is: 'my-button' }); // now a MyButton, was a plain button
```
