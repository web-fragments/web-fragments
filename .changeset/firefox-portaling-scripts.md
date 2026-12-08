---
'web-fragments': patch
---

fix(elements): don't run a pierced fragment's scripts again in the host page when it's portaled in Firefox 144+

When a pierced `<web-fragment-host>` was moved into its `<web-fragment>`, browsers that support `moveBefore()` used it without first making the fragment's scripts inert. Firefox 144 and newer then ran those scripts a second time, in the host page's window instead of the fragment's, which typically failed because the host page's `document` can't see the fragment's DOM. The scripts are now kept inert while the fragment is moved, as they already were in browsers without `moveBefore()`.
