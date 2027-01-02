---
title: 'Reframing'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-10-26
---

Reframing is a JavaScript and DOM virtualization technique unique to Web Fragments that provides isolation and encapsulation of an application running as a fragment, and prevents JavaScript collisions among fragments, and between the host application and fragments.

Each Web Fragment uses the `reframed` library that is an integral part of Web Fragments, to creates a clean JavaScript context into which all of the scripts associated with a given application are loaded and executed.

When a Web Fragment is destroyed, this JavaScript context is also destroyed, which frees up all the resources associated with the application.
This includes the data memory (objects created by the application), memory occupied by loaded code, the module registry, as well as any timers and listeners.
A fragment is destroyed when its `<web-fragment>` element is removed from the document. Moving the element keeps the fragment and its JavaScript context, see [Removing and moving the element](/documentation/elements#removing-and-moving-the-element).

Reframing is a differentiating and crucial feature of Web Fragments, and is enabled by default for all fragments.

## How it works

Reframing utilizes a hidden iframe, the [reframed iframe](/documentation/glossary#reframed-iframe), to create a clean JavaScript context that is used to load and evaluate all of scripts of the application running as a fragment.

The reframed iframe is not a typical iframe though.
It is a same-origin iframe, that has its `window.location` synchronized with the host application's `window.location`.
It is also monkey-patched with very lightweight patches of DOM and JavaScript APIs to create an illusion that the reframed iframe is the top level context and top level DOM document.

The goal of the monkey-patches is to preserve all of DOM and JavaScript APIs as they exist in the browser, but augment their implementation to perform the desired operation in the main DOM document, but scope it to the shadow DOM of the Web Fragment associated with the reframed iframe.

In this way, all the reframed iframe's DOM operations are "reframed" and safely executed in the main DOM document without causing collisions.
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
- A fragment's patches to an event of the DOM only work while the listeners that it added with `addEventListener()` run. After an `await` or in a timer, the event has its original members again, because the app shell can use the event at the same time. If the fragment patches the event there, before it dispatches the event, or in a handler such as `element.onclick`, the app shell sees the patch.

## Iframes inside a fragment

A fragment can insert iframes into its DOM, for example to embed a video or a payment form. These are [nested iframes](/documentation/glossary#nested-iframe), as opposed to the reframed iframe that runs the fragment's scripts. In this section, "iframe" always means a nested iframe.

Every iframe that a fragment inserts ends up in a shadow root. Chromium and WebKit leave such iframes out of the page's `window.frames`, so code running in one can't find itself in `window.parent.frames`. Firefox lists them there, but in every browser they are missing from the fragment's own `window.frames`, so a script in the fragment can't look up the iframes it inserted by name.
Some third-party scripts rely on that check. For example, each iframe that Stripe.js inserts to render a payment form checks that `window.parent.frames[window.name] === window.self`, and refuses to render if it isn't: the form stays empty and the console shows `IntegrationError: ... Element didn't mount normally.` Stripe.js also messages its iframes by name, so in Firefox the form stays empty too.

### Nested iframes and the load event

A script often listens for messages from an iframe below it:

```html
<script>
	window.addEventListener('message', (event) => {
		if (event.data === 'ready') showPaymentForm();
	});
</script>
<iframe src="https://payments.example.com/form"></iframe>
```

In a document, the iframe loads only after the script has run, so the script gets the message. In a [pierced](/documentation/glossary#piercing-eager-rendering) fragment, the scripts run after the fragment's HTML is parsed. The gateway therefore holds back every nested iframe below such a script: it sends the iframe's `src`, `srcdoc` and `onload` attributes as `data-inert-src`, `data-inert-srcdoc` and `data-inert-onload`, and Web Fragments restores them once the scripts above the iframe have run. Like in a document, scripts with `async`, `defer` or `type="module"` don't hold iframes back. If Web Fragments can't start in the page, for example because its JavaScript is blocked, these iframes stay empty.

The `load` event of a fragment, pierced or not, waits for its nested iframes, except for those with `loading="lazy"`, and for those that Web Fragments didn't hold back and that already show a page from another origin. Browsers don't tell a page that an iframe will never load, for example because its server refuses the connection, so the fragment waits at most 10 seconds for each one. Set `nestedIframeLoadTimeout`, in milliseconds, to wait shorter or longer, or to `Infinity` to wait without a limit:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.reports',
	routes: { navigations: ['/reports/:_*'] },
	endpoint: 'https://reports.example.com',
	nestedIframeLoadTimeout: 30_000, // the embedded reports are slow to load
});
```

### Exporting named iframes

A fragment that uses such a script opts in with `exportNamedIframes` in its gateway config:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.checkout',
	routes: { navigations: ['/checkout/:_*'] },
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
- A named iframe in the server-rendered html of a pierced fragment loads twice, unless it's below a script: once when the html is parsed, and again when it's moved out of the shadow root. A framework that hydrates that html finds a `<slot>` in the iframe's place, so render such iframes on the client only.
- A framework that renders the host page and hydrates or re-renders the children of `<web-fragment>` finds the fragment's iframes there. Don't let the host's framework manage the children of `<web-fragment>`.

Unnamed iframes stay in the fragment's shadow root.

### The named iframes warning

When a fragment that didn't set `exportNamedIframes` loads a named iframe from another origin, Web Fragments logs a warning in the browser console, once per fragment:

```
web-fragments: fragment "checkout" loaded the cross-origin iframe "__privateStripeFrame1234" (https://js.stripe.com). ...
```

If that iframe works, set `exportNamedIframes: false` to keep the fragment as it is and silence the warning.
