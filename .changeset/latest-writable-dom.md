---
'web-fragments': patch
---

fix(elements): run scripts inserted via a DocumentFragment in the fragment

A fragment script that inserted a `DocumentFragment` containing `<script>` elements had those scripts run in the host page's window instead of the fragment's. They now run in the fragment, like scripts inserted any other way.
