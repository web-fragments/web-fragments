---
'web-fragments': patch
---

fix(elements): destroy a pierced fragment when its `<web-fragment>` leaves before the fragment is ready

A pierced fragment is moved into its `<web-fragment>` element once the fragment is ready. If the app shell had removed the element by then, for example because the user had navigated on, the move failed with an unhandled `HierarchyRequestError` in Chrome and Firefox, and in all browsers the fragment kept running without anything that could remove it.

Now the fragment is destroyed when the element is removed, like a fragment that is in its element already, and the removed element dispatches no `load` event. If the element is inserted again later, it fetches the fragment:

```js
const fragment = document.createElement('web-fragment');
fragment.setAttribute('fragment-id', 'com.example.cart');
document.body.append(fragment);
// the pierced fragment isn't ready yet
fragment.remove();
// nothing of the fragment runs anymore

// later: the element fetches the fragment, and dispatches `load`
document.body.append(fragment);
```

An app can still replace the element with a new one before the fragment is ready, in the same task: the new element gets the pierced fragment.
