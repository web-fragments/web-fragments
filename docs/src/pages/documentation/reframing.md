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

As in a regular document, elements with an `id` are global variables in the fragment's scripts, and so are `<embed>`, `<form>`, `<img>` and `<object>` elements with a `name`.
The main difference is that an element that a script adds becomes a global variable a moment later, not immediately.
Use `document.getElementById()` if you need it right away:

```js
document.body.innerHTML = '<div id="cart"></div>';
document.getElementById('cart'); // the new element
await Promise.resolve();
cart; // works from now on
```

For several elements with the same `id`, you get a `NodeList` that doesn't change, instead of a live `HTMLCollection`.

## Iframes inside a fragment

A fragment can insert iframes into its DOM, for example to embed a video or a payment form.
Its scripts find them in `window.frames`, by index or by name, as in a regular document:

```html
<iframe name="map" src="https://maps.example.com"></iframe>
<script>
	window.length; // 1
	frames[0].postMessage('zoom in', 'https://maps.example.com');
	frames.map === frames[0]; // true
</script>
```

An iframe that a script adds is available by its name a moment later, like the elements above, but by its index immediately.

### What an iframe sees

Code _in_ an iframe has a different view: its `window.parent` is the page, not the fragment.

Every iframe that a fragment inserts ends up in a shadow root. Chromium and WebKit leave such iframes out of the page's `window.frames`, so code running in one can't find itself in `window.parent.frames`. Firefox lists them there.
Some third-party scripts rely on that check. For example, each iframe that Stripe.js inserts to render a payment form checks that `window.parent.frames[window.name] === window.self`, and refuses to render if it isn't: the form stays empty and the console shows `IntegrationError: ... Element didn't mount normally.` Stripe.js also messages its iframes, which only accept messages from their parent, so in Firefox the form stays empty too.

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

Unnamed iframes stay in the fragment's shadow root. Only those are in `window.length` and `window.frames[0]` of the fragment, because the named ones aren't in its DOM anymore.

### The named iframes warning

When a fragment that didn't set `exportNamedIframes` loads a named iframe from another origin, Web Fragments logs a warning in the browser console, once per fragment:

```
web-fragments: fragment "checkout" loaded the cross-origin iframe "__privateStripeFrame1234" (https://js.stripe.com). ...
```

If that iframe works, set `exportNamedIframes: false` to keep the fragment as it is and silence the warning.
