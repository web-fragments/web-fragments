---
'web-fragments': patch
---

Fix listener leak when a `<web-fragment>` is removed: listeners that the fragment registered on its `window` (for example `resize`, `popstate`, and the history listeners Web Fragments adds for each fragment) are now removed from the host page as soon as the `<web-fragment>` element is removed. Previously this cleanup relied on the `unload` event of the reframed iframe (the hidden iframe that runs the fragment's scripts), which Chromium blocks, so in Chrome and Edge those listeners kept running, and kept the removed fragment's memory alive. Web Fragments no longer adds an `unload` listener to the fragment iframe, which also stops the related permissions policy warning in Chromium's console.
