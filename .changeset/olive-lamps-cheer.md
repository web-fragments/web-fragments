---
'web-fragments': patch
---

Virtualize the Document API surface via a WebIDL-classified facade instead of ad-hoc per-property patches, and add a `debug` option to `initializeWebFragments()`.

Every `Document` member defined by the browser specs (per their WebIDL, via @webref/idl) is now classified as either virtualized (redirected to the fragment's DOM in the main document, exactly as before) or native (audited to pass through untouched). Virtualized members stay own properties of the fragment's `document`, so they behave as before.

With `initializeWebFragments({ debug: true })`, a fragment that uses a spec-defined `Document` member that hasn't been audited yet logs a one-time console warning, turning silently-wrong-document bugs into actionable ones. The WebIDL manifest behind these warnings is loaded on demand only in debug mode, and without debug mode the facade adds no cost to `document` lookups.
