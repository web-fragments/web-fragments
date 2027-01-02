---
'web-fragments': patch
---

fix(elements): let a fragment patch browser APIs without affecting the app shell

Apps, and the libraries they use, can patch the browser APIs that Web Fragments virtualizes the same way as on a page of their own. The patches work in the fragment, and the app shell and other fragments don't see them:

```js
// on the object or on its prototype: before, this was ignored or threw an error in a fragment
const { createElement } = Document.prototype;
Document.prototype.createElement = function (...args) {
	console.log('createElement', ...args);
	return createElement.apply(this, args);
};

// before, this also changed the app shell's navigator
navigator.sendBeacon = () => true;
```

- **Events:** what a fragment's listeners patch on an event, such as `event.stopPropagation`, is no longer visible to the app shell's listeners. An Angular app shell and an Angular fragment that both use incremental hydration no longer log `Cannot redefine property: stopPropagation` for each click in the fragment. Properties that aren't built in, such as `event.handled = true`, are still visible to everyone, unless the listener patches the event too. The patches are on such a shared event only while the fragment's listeners run, and no longer after an `await` or in a timer. Events that only the fragment gets, such as those of an `XMLHttpRequest`, keep them.
- **`addEventListener()` and `removeEventListener()`:** a patch to `EventTarget.prototype` gets the fragment's own `window`, `document` and listeners, once per call. Before, it also got the app shell's `window` and `document`, so a fragment's zone.js could mix up its listeners with those of the app shell's zone.js.
- **Errors in listeners** that a fragment adds to its `window`, `document`, `<html>` or `<body>` are now reported to the fragment's `window.onerror`, and not to the app shell's.
- **`document`:** its patched methods and properties can be patched again, on `document` and on `Document.prototype`.
- **`navigator`:** a fragment has its own `navigator`, which reads from the app shell's. So `navigator === window.parent.navigator` is now `false`, and properties that the app shell adds to its `navigator` don't show up in fragments.
- **`visualViewport`:** a fragment has its own, which follows the app shell's.
- **`IntersectionObserver`, `MutationObserver`, `ResizeObserver` and `CSSStyleSheet`:** a fragment has its own constructors, which create the same objects as the app shell's. Patches to `CSSStyleSheet.prototype` also apply to the style sheets of the fragment's `<style>` and `<link>` elements.
- **`Range`, `TreeWalker`, `NodeIterator` and `MediaQueryList`:** patches to their prototypes apply to the objects that a fragment gets from `document` and `matchMedia()`.
- **`innerWidth`, `innerHeight`, `outerWidth` and `outerHeight`** can be redefined.
