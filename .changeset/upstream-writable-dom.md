---
'web-fragments': patch
---

fix(elements): depend on `writable-dom` from npm instead of a GitHub fork

Installing `web-fragments` no longer fetches and builds a fork of `writable-dom` from GitHub. It now uses `writable-dom@1.0.3` from npm, so installs are faster and work in environments without GitHub access.
