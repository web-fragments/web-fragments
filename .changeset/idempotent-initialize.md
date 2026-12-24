---
'web-fragments': patch
---

fix(elements): make `initializeWebFragments()` safe to call more than once

Calling `initializeWebFragments()` a second time threw because the custom elements were already defined. Later calls now skip elements that are already registered. If either element name is already defined by something else, such as another copy of web-fragments, `initializeWebFragments()` registers neither element and logs a warning instead of throwing.

```ts
import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();
initializeWebFragments(); // used to throw, now does nothing
```
