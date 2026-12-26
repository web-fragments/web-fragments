---
title: 'Reframing'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-10-26
---

Reframing is a JavaScript and DOM virtualization technique unique to Web Fragments that provides isolation and encapsulation of an application running as a fragment, and prevents JavaScript collisions among fragments, and between the host application and fragments.

Each Web Fragment uses the `reframed` library that is an integral part of Web Fragments, to creates a clean JavaScript context into which all of the scripts associated with a given application are loaded and executed.

When a Web Fragment is destroyed, this JavaScript context is also destroyed, which frees up all the resources associated with the application.
This includes the data memory (objects created by the application), memory occupied by loaded code, the module registry, as well as any timers and listeners.

Reframing is a differentiating and crucial feature of Web Fragments, and is enabled by default for all fragments.

## How it works

Reframing utilizes a hidden iframe to create a clean JavaScript context that is used to load and evaluate all of scripts of the application running as a fragment.

The iframe is not a typical iframe though.
It is a same-origin iframe, that has its `window.location` synchronized with the host application's `window.location`.
It is also monkey-patched with very lightweight patches of DOM and JavaScript APIs to create an illusion that the iframe is the top level context and top level DOM document.

The goal of the monkey-patches is to preserve all of DOM and JavaScript APIs as they exist in the browser, but augment their implementation to perform the desired operation in the main DOM document, but scope it to the shadow DOM of the Web Fragment associated with the iframe.

In this way, all the iframe's DOM operations are "reframed" and safely executed in the main DOM document without causing collisions.
This is why the internal library as well as the technique are called "reframed" and "reframing" respectively.

The scripts in a fragment's HTML run in the same order as in a regular document, whether or not the fragment is pierced.
For example, an inline script can use a library that a `<script src>` above it loads:

```html
<script src="/library.js"></script>
<script>
	library.init(); // runs once library.js has loaded and run
</script>
```

## Monkey-patching browser APIs in a fragment

Apps and libraries often patch browser APIs, for example to track requests or to delegate events. Code in a fragment can do that too, on an object or on its prototype. The patches work in the fragment, but the app shell and other fragments don't see them:

```js
const { createElement } = Document.prototype;
Document.prototype.createElement = function (...args) {
	console.log('createElement', ...args);
	return createElement.apply(this, args);
};

document.createElement('p'); // logs "createElement p", but not when the app shell creates an element
```

The app shell and the fragment get the same event object for an event in the fragment. If a listener of the fragment patches a built-in member of the event, such as `event.stopPropagation`, the listeners of the app shell still get the original. Other properties, such as `event.handled = true`, are visible to everyone, unless the listener patches the event in the same call.

A few patches don't work like on a page of their own:

- The DOM elements of a fragment, and the events that the browser creates, belong to the app shell's JavaScript context. So patches to `Element.prototype` or `Event.prototype` in a fragment don't apply to them. Patch the element or the event itself instead.
- Objects that a fragment gets from the app shell's `navigator`, such as `navigator.clipboard`, are shared with the app shell, so a patch to one of them affects the whole page.
- A fragment's patches to an event only work while the listeners that it added with `addEventListener()` run. After an `await` or in a timer, the event has its original members again, because the app shell can use the event at the same time. If the fragment patches the event there, before it dispatches the event, or in a handler such as `element.onclick`, the app shell sees the patch.

## Iframes inside a fragment

A fragment can insert iframes into its DOM, for example to embed a video or a payment form.

Every iframe that a fragment inserts ends up in a shadow root. Chromium and WebKit leave such iframes out of the page's `window.frames`, so code running in one can't find itself in `window.parent.frames`. Firefox lists them there, but in every browser they are missing from the fragment's own `window.frames`, so a script in the fragment can't look up the iframes it inserted by name.
Some third-party scripts rely on that check. For example, each iframe that Stripe.js inserts to render a payment form checks that `window.parent.frames[window.name] === window.self`, and refuses to render if it isn't: the form stays empty and the console shows `IntegrationError: ... Element didn't mount normally.` Stripe.js also messages its iframes by name, so in Firefox the form stays empty too.

### Exporting named iframes

A fragment that uses such a script opts in with `exportNamedIframes` in its gateway config:

```ts
gateway.registerFragment({
	fragmentId: 'checkout',
	routePatterns: ['/checkout/:_*'],
	endpoint: 'https://checkout.example.com',
	exportNamedIframes: true, // the checkout uses Stripe.js
});
```

Web Fragments then keeps every **named** iframe that the fragment inserts (an `<iframe>` with a `name` attribute) out of the fragment's shadow root:
the iframe lives in the light DOM of the `<web-fragment>` element, and a `<slot>` placeholder renders it exactly where the fragment inserted it.
The iframe is then a regular child frame of the host window, so `window.parent.frames[name]`, `window.parent.length` and `postMessage()` with `window.parent` work inside it.
The code for this is loaded only for fragments that opt in.

The fragment can still look the iframe up by name, as `window.frames[name]` or `window[name]`, like Stripe.js does to message its iframes.
Messages that the fragment sends through that lookup, for example `window.frames[name].postMessage(message, origin)`, arrive in the iframe from its `window.parent`, the host window, so iframes that only accept messages from their parent accept them.

The fragment can notice a few side effects for its named iframes, which is why this is opt-in:

- The fragment's stylesheets don't match the iframe, not even with `::slotted()`, while the host page's stylesheets do. Style the iframe with inline styles, like Stripe.js does.
- The iframe's `parentNode` is the `<web-fragment>` element, and `querySelector()` on the iframe's container doesn't find it. The fragment's own reference to the iframe keeps working: it can pass the iframe to `insertBefore()`, `removeChild()` and `replaceChild()` of its container, and removing the container (or the iframe) removes the iframe.
- Messages that the fragment sends with `iframe.contentWindow.postMessage()` arrive with `event.source` set to the fragment's own window, not to the iframe's `window.parent`. Send them through `window.frames[name]` instead.
- A named iframe in the server-rendered html of a pierced fragment loads twice: once when the html is parsed, and again when it's moved out of the shadow root. A framework that hydrates that html finds a `<slot>` in the iframe's place, so render such iframes on the client only.
- A framework that renders the host page and hydrates or re-renders the children of `<web-fragment>` finds the fragment's iframes there. Don't let the host's framework manage the children of `<web-fragment>`.

Unnamed iframes stay in the fragment's shadow root.

### The named iframes warning

When a fragment that didn't set `exportNamedIframes` loads a named iframe from another origin, Web Fragments logs a warning in the browser console, once per fragment:

```
web-fragments: fragment "checkout" loaded the cross-origin iframe "__privateStripeFrame1234" (https://js.stripe.com). ...
```

If that iframe works, set `exportNamedIframes: false` to keep the fragment as it is and silence the warning.
