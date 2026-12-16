---
'web-fragments': patch
---

fix(elements): run a fragment's event listeners in its zone.js zones, so Angular fragments update their views

In an Angular fragment that uses zone.js, `(click)` and other event handlers updated the component state, but the view didn't update until something else ran change detection. Every listener that a fragment adds now runs in the fragment's own Angular zone, like in a standalone app.

It doesn't matter what the listener's target is or how it was created. This covers the fragment's `window` and `document`, elements that Angular renders or hydrates from server-rendered HTML, elements inside a nested shadow root, elements that aren't attached to the page yet, and other objects such as the result of `matchMedia()`:

```js
// inside an Angular fragment
const button = template.content.cloneNode(true).querySelector('button');
button.addEventListener('click', onClick); // runs in the fragment's Angular zone
container.append(button);
```

If the app shell uses zone.js too, its listeners keep running in its own zones, also when their target is an element inside a fragment. The app shell can load zone.js before Web Fragments, or shortly after while the page is loading. Loading zone.js lazily later on isn't supported. See [Using zone.js](https://web-fragments.dev/documentation/elements#using-zonejs).
