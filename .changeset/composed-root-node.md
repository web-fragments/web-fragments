---
'web-fragments': patch
---

fix(elements): return the fragment's document from `getRootNode({ composed: true })` inside of a shadow root

In a fragment, `getRootNode({ composed: true })` of an element in a shadow root, such as that of a web component, returned the document of the app shell, and not the fragment's `document`:

```js
// in a fragment
const shadowRoot = document.querySelector('#host').attachShadow({ mode: 'open' });
const button = shadowRoot.appendChild(document.createElement('button'));

button.getRootNode({ composed: true }) === document; // was false, is true now
```
