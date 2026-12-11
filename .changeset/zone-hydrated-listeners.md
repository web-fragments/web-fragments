---
'web-fragments': patch
---

fix(elements): run listeners on a fragment's server-rendered elements in its zone.js zones, so hydrated Angular fragments update their views

Event handlers that an Angular fragment with zone.js bound to elements of its server-rendered HTML, for example after hydration, still ran outside the fragment's Angular zone, so the view didn't update. Listeners on any element in a fragment's DOM, including elements created with `innerHTML` or `cloneNode()`, now run in the fragment's zones.
