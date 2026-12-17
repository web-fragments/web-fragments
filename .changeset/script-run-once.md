---
'web-fragments': patch
---

fix(elements): run fragment scripts once, and only where the browser would run them

- Scripts with any JavaScript MIME type now run in the fragment, compared the way the browser compares them: `application/javascript`, `Text/JavaScript`, a type with surrounding spaces, or a legacy `language` attribute. Before, only an exact `text/javascript`, `module`, `importmap`, `speculationrules` or an empty type ran.
- The fragment's copies of its scripts no longer run again in the host page when the host page moves a `<web-fragment>`, or when the fragment re-inserts one of its scripts. Inline scripts that the fragment inserts without text and fills in later no longer run in the host page either.
- A copy of a script that already ran (for example from `cloneNode()`) doesn't run again, as outside of a fragment. A data block whose type is changed to JavaScript still runs when it's re-inserted or replaced with a copy, as consent managers and lazy loaders expect.
