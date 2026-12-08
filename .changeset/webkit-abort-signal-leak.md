---
'web-fragments': patch
---

Fix fragment listeners that kept running in Safari: when a fragment adds a listener to its `window` or `document`, Web Fragments registers a copy on the host page and removes it through an abort signal. In Safari that signal could be garbage collected while the listener was still registered, so aborting the `AbortSignal` passed to `addEventListener()`, or removing the `<web-fragment>`, didn't remove the listener.
