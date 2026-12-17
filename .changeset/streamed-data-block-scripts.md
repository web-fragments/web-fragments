---
'web-fragments': patch
---

fix(elements): keep rendering a fetched fragment after external scripts that browsers don't wait for

A fragment that wasn't pierced, for example after a soft navigation, stopped rendering at an external script with a type that isn't JavaScript. Consent managers use such scripts:

```html
<script type="text/plain" data-consent="analytics" src="/analytics.js"></script>
<p>This now renders.</p>
```

External module scripts with a type such as `type="MODULE"` stopped the fragment in the same way.
