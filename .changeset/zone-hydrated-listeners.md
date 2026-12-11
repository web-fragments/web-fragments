---
'web-fragments': patch
---

fix(elements): run listeners on a fragment's server-rendered elements in its zone.js zones, so hydrated Angular fragments update their views

Event handlers that an Angular fragment with zone.js bound to elements of its server-rendered HTML, for example after hydration, still ran outside the fragment's Angular zone, so the view didn't update. Listeners on any element in a fragment's DOM, including elements created with `innerHTML` or `cloneNode()`, now run in the fragment's zones.

Note for apps whose host page also uses zone.js: a listener that the host page adds to an element _inside_ a fragment now runs in the fragment's zones rather than the host's, so the host's Angular app doesn't run change detection after it. Listeners on `<web-fragment>` and on the host's own elements are unaffected.
