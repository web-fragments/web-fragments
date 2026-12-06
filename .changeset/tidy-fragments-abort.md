---
'web-fragments': patch
---

fix(reframed): abort fragment listeners when the host is unmounted

`reframed()` now returns an `abort` function that tears down the listeners a fragment registered on the host window and document. `WebFragmentHost.disconnectedCallback()` calls it before removing the iframe, so those listeners no longer leak when the `unload` event is unavailable (for example, when it is blocked by Permissions Policy in Chromium). The iframe `unload` listener remains as a fallback.
