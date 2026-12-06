---
'web-fragments': patch
---

fix(elements): let layered app styles override the default `display` of fragment elements

The default `display: block` styles for `<web-fragment>`, `<web-fragment-host>` and the elements that stand in for a fragment's `<html>` and `<body>` were unlayered. Unlayered rules beat every cascade layer regardless of specificity, so they overrode app styles that live in a layer, such as a utility class from a CSS framework that uses `@layer` (Tailwind CSS and most modern ones do) on the fragment's `<body>` or on `<web-fragment>`. This affected fragments rendered by `<web-fragment>` and fragments pierced into the host page by `web-fragments/gateway`.

The defaults now live in a `web-fragments-defaults` cascade layer that is declared first, so every app layer wins over them. Unlayered app styles behave as before. The fragment's head stays hidden: its `display: none` is still unlayered, so no layered app style can reveal it.

Layered app rules that match these elements now apply where they were ignored before. For example, a layered reset such as `* { all: unset; }` now also resets their `display`. If that changes your layout, scope the rule so it doesn't match these elements, or set their `display` explicitly.
