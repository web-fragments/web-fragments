---
'web-fragments': patch
---

fix(elements): run fragments' `requestAnimationFrame()` callbacks in Firefox

A fragment's `requestAnimationFrame()` callbacks never ran in Firefox, because Firefox doesn't run them in the reframed iframe, the hidden iframe that runs the fragment's scripts. Animation frames are now scheduled on the main window in every browser. This fixes React 19 streamed content (for example a `<Suspense>` boundary resolved by a React Router loader) staying hidden in a pierced fragment in Firefox.
