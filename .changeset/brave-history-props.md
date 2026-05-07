---
'web-fragments': patch
---

fix(reframed): make patched history properties configurable and writable

The `history` property on bound fragment windows and the `pushState`, `back`, `forward` and `length` overrides on unbound fragment windows were defined without `configurable` and `writable`, which made them permanently locked. Frameworks, extensions or tooling that wrap or re-define these properties inside a fragment no longer throw.
