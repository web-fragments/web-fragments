---
'web-fragments': patch
---

fix(elements): update writable-dom to 1.0.7

`<web-fragment>` now streams fragment HTML with `writable-dom` 1.0.7, which fixes several bugs with inline scripts in streamed HTML:

- an inline script could run before its closing tag arrived, when a streamed chunk ended with text inside the script that looks like an end tag (for example `//</div>`), or when the script was inside SVG
- an inline script that was the last child of an element followed by more content never ran
- inline script and style text was copied twice, and unchanged text was rewritten (and styles parsed again)
