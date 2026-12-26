---
'web-fragments': patch
---

fix(elements): run the scripts that a custom element appends to its shadow root in the fragment

A script that a custom element of a fragment inserted with `append()`, `prepend()` or `replaceChildren()` of its shadow root ran in the app shell's window, where it found none of the fragment's globals:

```js
// in a fragment
customElements.define(
	'cart-badge',
	class extends HTMLElement {
		constructor() {
			super();
			this.attachShadow({ mode: 'open' });
		}
		connectedCallback() {
			const script = document.createElement('script');
			script.textContent = 'cart.showBadge()'; // ReferenceError: cart is not defined
			this.shadowRoot.append(script);
		}
	},
);
```

Now it runs in the fragment, like a script that `appendChild()` inserts. In Firefox and Safari, that needs a shadow root which the element attaches in its constructor. These three methods still run a script in the app shell's window for a shadow root that is attached later, or that belongs to another element, such as a `<div>`: use `appendChild()` or `insertBefore()` there.
