---
'web-fragments': patch
---

fix(elements): make `initializeWebFragments()` safe to call more than once

Calling `initializeWebFragments()` a second time threw because the custom elements were already defined. Later calls now skip elements that are already registered. If another copy of web-fragments registered them first, `initializeWebFragments()` logs a warning instead of throwing.
