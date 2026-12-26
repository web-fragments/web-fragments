---
'web-fragments': patch
---

fix(elements): keep a pierced fragment removable when its `<web-fragment>` leaves before the fragment is ready

A pierced fragment is moved into its `<web-fragment>` element once the fragment is ready. If the app shell had removed the element by then, for example because the user had navigated on, the move failed with an unhandled `HierarchyRequestError` in Chrome and Firefox, and in all browsers the fragment kept running without anything that could remove it.

Now the fragment stays where the gateway put it, and the removed element dispatches no `load` event. The next `<web-fragment>` for the fragment that is inserted shows it, also if it's the same element again, and removing that element destroys the fragment as usual:

```js
const fragment = document.createElement('web-fragment');
fragment.setAttribute('fragment-id', 'cart');
document.body.append(fragment);
// the pierced fragment isn't ready yet
fragment.remove();

// later: the fragment moves into the element, which dispatches `load`
document.body.append(fragment);
```
