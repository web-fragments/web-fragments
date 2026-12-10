---
'web-fragments': patch
---

fix(elements): run inline scripts that get their text after they're inserted

A streamed fragment response sometimes ends a chunk right after an opening `<script>` tag. The script was then inserted without any text, and it never ran once its text arrived, so the fragment intermittently missed some of its scripts. In Qwik 1 fragments loaded after the page, this lost Qwik's event registration, and the fragment didn't resume. Now, like in browsers, such a script runs in the fragment once its text is inserted, and never in the main window:

```js
// in a fragment
const script = document.createElement('script');
document.body.appendChild(script); // nothing runs yet
script.appendChild(document.createTextNode('console.log("runs now")'));
```
