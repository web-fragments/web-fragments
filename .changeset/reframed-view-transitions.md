---
'web-fragments': patch
---

fix(elements): run fragments' view transition updates in Firefox

Firefox never ran the update callback of `document.startViewTransition()` called by a fragment, so frameworks that apply a client-side navigation inside a view transition (such as Qwik City) changed the URL but never rendered the new page. A fragment isn't rendered by its own document, so its view transitions couldn't animate anything in any browser. Fragments now skip them, the same way browsers skip view transitions in hidden documents: the update callback runs, `ready` rejects with an `InvalidStateError` and `finished` resolves once the update is done.

```js
// in a fragment
const transition = document.startViewTransition(() => renderNextPage());
await transition.updateCallbackDone; // the page is updated, in every browser
```
