---
'web-fragments': patch
---

fix(elements): don't install a fork of `writable-dom` from GitHub

Installing `web-fragments` no longer fetches and builds a fork of `writable-dom` from GitHub, so installs are faster and work in environments without GitHub access.
