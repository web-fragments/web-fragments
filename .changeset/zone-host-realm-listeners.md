---
'web-fragments': patch
---

fix(elements): run a fragment's event listeners in its zone.js zones, so Angular fragments update their views

In an Angular fragment that uses zone.js, `(click)` and other event handlers updated the component state, but the view didn't update until something else ran change detection. Web Fragments now registers a fragment's event listeners through the `addEventListener()` that zone.js patches in the fragment, so they run in the fragment's Angular zone, like in a standalone app.

This covers listeners on the fragment's `window` and `document`, and on elements the fragment creates with `document.createElement()` or `document.createElementNS()`, which Angular uses to render its templates. Listeners on elements created by the HTML parser, such as the fragment's server-rendered HTML or `innerHTML`, still run outside the fragment's zones.
