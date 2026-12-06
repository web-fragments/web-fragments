---
'web-fragments': patch
---

fix(elements): run scripts inserted via a DocumentFragment in the fragment, and update writable-dom to 1.0.6+

- A fragment script that inserted a `DocumentFragment` containing `<script>` elements had those scripts run in the host page's window instead of the fragment's. They now run in the fragment, like scripts inserted any other way.
- `<web-fragment>` now streams fragment HTML with the latest `writable-dom` (^1.0.6), which fixes streaming of inline scripts and styles and reduces DOM mutations while streaming.
