---
'web-fragments': patch
---

fix(elements): stop the animation frames and media query listeners of a removed fragment

When a `<web-fragment>` was removed, its `requestAnimationFrame()` loop went on, and its `matchMedia()` listeners stayed registered. Both also kept all of the fragment's memory. Now they end together with the fragment.

```js
// inside a fragment: both end when the app shell removes the <web-fragment>
matchMedia('(min-width: 600px)').addEventListener('change', updateLayout);
requestAnimationFrame(function animate() {
	draw();
	requestAnimationFrame(animate);
});
```
