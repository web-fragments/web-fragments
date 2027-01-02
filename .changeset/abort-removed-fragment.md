---
'web-fragments': patch
---

fix(elements): stop loading a fragment when its `<web-fragment>` is removed

When a `<web-fragment>` was removed from the document while its fragment was still loading, the request for the fragment's HTML went on until the server had answered it. Chrome and Safari open at most six connections to a server over HTTP/1.1, so an app shell that replaces fragments faster than their server answers, for example while the user clicks through its navigation, had to wait with its own requests. The removed element could also still dispatch an `error` event, if the response had failed, and images further down in the HTML could still be requested.

Now the request is aborted when the element is removed, like the request of an `<iframe>` that is removed: the fragment's server sees the connection close, and the network panel of the browser shows the request as cancelled. A removed element dispatches neither `load` nor `error`:

```js
const fragment = document.createElement('web-fragment');
fragment.setAttribute('fragment-id', 'com.example.recommendations');
fragment.addEventListener('error', showFallback);
slot.append(fragment);

// The user navigates on before the fragment has loaded.
// This aborts the request, and showFallback() isn't called anymore.
fragment.remove();
```
