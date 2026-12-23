---
'web-fragments': patch
---

fix(elements): recognize a fragment's `<html>`, `<head>` and `<body>` when their prototype was changed

Inside a fragment, these elements are rendered as `<wf-html>`, `<wf-head>` and `<wf-body>`, and act like the originals.
If code had changed the prototype of such an element before it was inserted, the element was skipped, so its `tagName`
was `WF-BODY` instead of `BODY`, for example. It's now recognized whatever its prototype is:

```js
const body = document.body.cloneNode();
Object.setPrototypeOf(body, Object.create(Object.getPrototypeOf(body)));
document.documentElement.append(body);
body.tagName; // 'BODY', was 'WF-BODY'
```
