---
'web-fragments': patch
---

fix(elements): run every event listener that a fragment adds in its zone.js zones, whatever the listener's target

Web Fragments now recognizes a fragment's listeners by where they were created. They run in the fragment's zones on any target, including elements from parsed HTML inside a nested shadow root, elements created with `innerHTML` or `cloneNode()` that aren't attached to the fragment yet, and objects such as the result of `matchMedia()`.

```js
// inside an Angular fragment
const button = template.content.cloneNode(true).querySelector('button');
button.addEventListener('click', onClick); // runs in the fragment's Angular zone
container.append(button);
```

Listeners that the host page adds keep running in the host page's zones, also when their target is an element inside a fragment. This works when the host page loads its own zone.js before the first fragment, as Angular apps do, and also when zone.js loads shortly after it while the page is loading. Loading zone.js lazily later on isn't supported.
