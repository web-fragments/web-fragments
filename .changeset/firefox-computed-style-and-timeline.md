---
'web-fragments': patch
---

fix(elements): compute styles and run constructed animations in fragments in Firefox

In Firefox, `getComputedStyle()` returned an empty style for every element of a fragment, and `document.timeline` stood still, so an animation that the fragment's code constructed never started. Firefox doesn't render the hidden iframe that runs the fragment's scripts, and both need a rendered document. Code that measures elements or reads CSS custom properties got empty strings, and code that waited for such an animation waited forever.

```js
// in a fragment
getComputedStyle(document.body).getPropertyValue('--brand-color'); // was '' in Firefox

const fade = new Animation(new KeyframeEffect(dialog, { opacity: [0, 1] }, 200));
fade.play();
await fade.finished; // never resolved in Firefox
```

`getComputedStyle()` of a fragment is now answered by the window that renders the fragment's elements, in every browser. In Firefox, `document.timeline` of a fragment is now a timeline that advances, and `new Animation(effect)` uses it. So is a timeline that the fragment makes with `new DocumentTimeline()`. Like in an iframe, their time counts from when the fragment's realm was created, the same as `performance.now()` and the timestamps of `requestAnimationFrame()` in the fragment. Chromium and WebKit already did all of this, and nothing changes there.
