---
title: 'Elements'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2025-03-17
---

Web Fragments uses `custom elements` as an implementation detail to embed applications in an existing user-interface. By using custom elements keep the implementation lightweight and benefit from using `shadowRoot` for style encapsulation.

Additionally, all scripts of the fragment application execute in an isolated JavaScript context.

## Custom elements registration

Before using the Web Fragments on the client-side of an application, the library needs to be initialized via exported `initializeWebFragments()` function:

```javascript
import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();
```

This initialization should occur as early as possible during the bootstrap of a the existing application. Calling `initializeWebFragments()` again later is harmless.

Please notice that different frameworks may require additional utilities to work with `custom elements`. For example `Angular` needs `CUSTOM_ELEMENTS_SCHEMA` to be provided.

### Using zone.js

Angular apps that use [zone.js](https://www.npmjs.com/package/zone.js) work both as the app shell and as fragments, also on the same page. Each one loads its own zone.js, and its event listeners run in its own zones, whichever of them the listener's target belongs to.

The app shell should load zone.js as early as possible, like Angular CLI apps do. Both of these orders work:

- zone.js first, then Web Fragments
- Web Fragments first, then zone.js while the page is still loading, for example when a script at the top of `<head>` initializes Web Fragments and Angular loads zone.js at the end of `<body>`

```html
<head>
	<!-- calls initializeWebFragments() -->
	<script type="module" src="web-fragments-setup.js"></script>
</head>
<body>
	<web-fragment fragment-id="com.example.cart"></web-fragment>
	<app-root></app-root>
	<!-- loads zone.js -->
	<script type="module" src="polyfills.js"></script>
	<script type="module" src="main.js"></script>
</body>
```

A few things aren't supported in the app shell:

- Loading zone.js lazily, long after the first fragment was created.
- Replacing `addEventListener()` or `removeEventListener()` on the app shell's `EventTarget.prototype` with `Object.defineProperty()` after the first fragment was created. Assign the replacement instead: `EventTarget.prototype.addEventListener = myAddEventListener`. Reading the method back then returns a wrapper around the replacement.

A fragment's listener object without a prototype, such as `Object.assign(Object.create(null), { handleEvent() {} })`, is treated as the app shell's listener, so it doesn't run in the fragment's zones. Use a function or a regular object instead.

## The `<web-fragment>` element

`<web-fragment>` is a custom element responsible for marking the location in the existing application where a Web Fragment should be nested.

`<web-fragment>` have a `fragment-id` attribute to uniquely identify the fragment.

```html
<web-fragment fragment-id="com.example.cart"></web-fragment>
```

Like an `<iframe>`'s `src`, `fragment-id` can be set after the element is inserted into the document, as frameworks do with bound attributes such as Angular's `[attr.fragment-id]`: the element waits for it.
If you set `fragment-id` after inserting the element, set `src` in the same task. If the element already has its `fragment-id` when you insert it, set `src` before inserting it.
Once the element is in the document with a `fragment-id`, changing its `fragment-id` is ignored, with a warning in the console: insert a new `<web-fragment>` to show another fragment.

Many frameworks reuse the same element when a route changes and only update its attributes. To show another fragment, give the element a key, so that the framework creates a new element. For example, in React:

```jsx
<web-fragment key={id} fragment-id={id} />
```

Vue has `:key` and Svelte has `{#key id}` for the same purpose.

By default, `<web-fragment>` will create a bound fragment, which shares (binds) `window.location` and navigation history with the existing application that contains the fragment.
The `window.location` in a bound fragment is initialized to the current `window.location` of the top level application.
Navigation initialized from the existing application or a web fragment will be reflected in both contexts.

Optionally, a fragment can be created with the `src` attribute, which specifies the url from which the fragment should be initialized.
This will cause a creation of an "unbound" fragments, which has its own `window.location` and history, both of which are independent of that of the rest of the application or other fragments.

### Removing and moving the element

A fragment lives as long as its `<web-fragment>` is in the document.

Removing the element destroys the fragment, as removing an `<iframe>` destroys its document: its scripts, timers and requests stop, its memory is released, and the element is empty. If you insert the element again later, it loads the fragment from the start, and dispatches `load` or `error` again.

Moving the element keeps the fragment running, with its state, unlike an `<iframe>`, which loads again when it's moved. A move is anything that has the element back in the document when the code that took it out is done, without an `await` or a callback in between: `append()` or `insertBefore()` for an element that's in the document or for one of its ancestors, `moveBefore()`, or `remove()` right before inserting it. That's what frameworks do when they reorder a list, and what drag and drop libraries do.

```js
// a move: the fragment keeps running, and keeps its state
sidebar.append(document.querySelector('web-fragment'));

// not a move: the fragment is destroyed, and loads again a second later
const fragment = document.querySelector('web-fragment');
fragment.remove();
setTimeout(() => sidebar.append(fragment), 1000);
```

The browser treats the fragment's content like any other content that is moved: an `<iframe>` in it loads again, unless you move the element with [`moveBefore()`](https://developer.mozilla.org/en-US/docs/Web/API/Element/moveBefore) in a browser that keeps its state then.

A pierced fragment that isn't ready yet waits a little longer for its element: it's destroyed a task after the element left the document, and not when the code that removed the element is done. So an app that replaces the element with a new one in the same task gets the pierced fragment in the new element.

A `<web-fragment>` shows its fragment only in the document that loaded Web Fragments. Moving the element into another document, such as the one of an `<iframe>` or of a picture-in-picture window, destroys the fragment like removing the element does, and the element stays empty over there. It loads the fragment again when you move it back.

```js
// the fragment is destroyed, and the element is empty in the other document
pictureInPictureWindow.document.body.append(fragment);

// back in its document, the element loads the fragment again
sidebar.append(fragment);
```

### Showing a fragment more than once

A page can contain any number of unbound copies of a fragment, next to a bound one or without it. Each copy has its own `src`, location and history:

```html
<web-fragment fragment-id="com.example.product-card" src="/product-card?sku=1"></web-fragment>
<web-fragment fragment-id="com.example.product-card" src="/product-card?sku=2"></web-fragment>
```

The browser loads these copies. The gateway pierces only the bound fragment into the page.

A bound fragment can be on a page only once, because it shares the page's location, and a second copy would show the same content. If a page contains a second bound `<web-fragment>` with the same `fragment-id`, only the first element shows the fragment. The second one fails to load: it logs an error that names the fragment, fires an [`error` event](#load-and-error-events), and shows nothing. It doesn't load later on, even if the first element is removed.

An app can still replace a `<web-fragment>` with a new one with the same `fragment-id`, as long as it removes the old element in the same task in which it inserts the new one. If the old one stays in the page for longer, for example while an exit animation runs, the new one fails. If you need that, please tell us about your use case in [#443](https://github.com/web-fragments/web-fragments/issues/443).

The gateway also logs an error if it finds a second bound element in the app shell's HTML. It ignores elements inside a `<template>`, unless the template is a declarative shadow root (`shadowrootmode`).

To show a bound fragment a second time, register it with the gateway again, with the same config and under another `fragmentId`, and give the second element that id. Register it after the first one: the request for a page doesn't name a fragment, so the gateway pierces the first registered fragment that matches. Set `piercing: false` if the second copy should always load in the browser:

```js
const cart = { endpoint: 'https://cart.example.com', routes: { navigations: ['/cart/:_*'] } };

gateway.registerFragment({ fragmentId: 'com.example.cart', ...cart });
gateway.registerFragment({ fragmentId: 'com.example.cart-sidebar', ...cart, piercing: false });
```

```html
<main><web-fragment fragment-id="com.example.cart"></web-fragment></main>
<aside><web-fragment fragment-id="com.example.cart-sidebar"></web-fragment></aside>
```

Both elements are bound, so both follow the page's location.

Both bound and unbound fragments run in a dedicated JavaScript context through [reframing](/documentation/reframing) — a virtualization technique unique to Web Fragments.

## Load and error events

Like `<img>` and `<iframe>`, `<web-fragment>` tells the application when its fragment has loaded or failed to load:

- `load` fires once the fragment has loaded: after the fragment's own `window` `load` event, and once the fragment is displayed in the `<web-fragment>` element.
- `error` fires if the fragment failed to load. It's an [`ErrorEvent`](https://developer.mozilla.org/en-US/docs/Web/API/ErrorEvent) whose `error` property holds the reason: the fragment's HTML couldn't be fetched (a network error before or while the response arrives, with the original error as `error.cause`, or a response other than HTTP 200), or the fragment couldn't be initialized (for example because the gateway has no fragment registration for its URL).

Each `<web-fragment>` dispatches one of the two events, once for each time that it loads its fragment, after it's connected to the document, so a listener added right after inserting the element won't miss it.
[Moving the element](#removing-and-moving-the-element) dispatches no second event. Removing it and inserting it again later does, as for an `<iframe>`, because the fragment loads again.
The events don't bubble, so add the listeners to the `<web-fragment>` element itself.

An element that is removed from the document before its fragment has loaded stops loading it: the request for the fragment's HTML is aborted, and the element dispatches neither event, like an `<iframe>` that is removed while it loads.
A [pierced](#server-side-piercing) fragment that hasn't moved into the element by then is destroyed with it, unless another `<web-fragment>` for it was inserted in the same task, which gets it then.

Use them, for example, to show a loading indicator, a fallback with a retry button, or to report errors to your error monitoring service:

```javascript
const fragment = document.createElement('web-fragment');
fragment.setAttribute('fragment-id', 'com.example.recommendations');
slot.append(fragment);

slot.setAttribute('aria-busy', 'true');

fragment.addEventListener('load', () => {
	slot.setAttribute('aria-busy', 'false');
});

fragment.addEventListener('error', (event) => {
	slot.setAttribute('aria-busy', 'false');
	reportError(event.error);
	showFallback(slot, { retry: () => fragment.replaceWith(createFragment()) });
});
```

A fragment that failed to load can't be reloaded in place. To retry, replace the `<web-fragment>` with a new one, or remove it and insert it again later.

## Server-side piercing

Server-side piercing refers to he process through which the legacy app shell is combined with the server-side rendered HTML stream of a fragment.

It allows the eager display and initialization of a fragment at the moment of bootstrapping the shell application.

[piercing-styles](/documentation/glossary#piercing-eager-rendering) configured during fragment registration, help positioning the fragment in the correct slot.

![web fragments middleware](../../assets/images/wf-middleware.drawio.png)

## Routing of fragment's requests

All requests initiated from DOM or JavaScript of a fragment are intercepted by the fragment gateway middleware.
This middleware sits in front of the legacy application, identifies requests originating from the fragment via the `routePattern` in the fragment registration configuration, and reroutes all assets requests to the right fragment endpoint.

`<web-fragment>` adds an `X-Web-Fragment-Id` header, set to its `fragment-id`, to the fragment's own same-origin `fetch()` and `XMLHttpRequest` calls, and to the requests it makes for the fragment's html. When the route patterns of several fragments match a request, the gateway uses this header to serve it from the right one.

- Cross-origin calls aren't tagged: a custom header would make the browser send a CORS preflight request, which third-party APIs often reject.
- On a same-origin call, a value of `X-Web-Fragment-Id` that the fragment's code set itself is replaced with the fragment's id.
- If the server redirects a same-origin call to another origin, such as a file host, the browser sends a CORS preflight request there because of the header. If that origin rejects it, a `GET` or `HEAD` `fetch()` call is sent again once without the header. Other redirected calls, including all `XMLHttpRequest` calls, need the other origin to allow `X-Web-Fragment-Id` in `Access-Control-Allow-Headers`.
- Requests the browser makes on its own, such as for scripts, styles and images, and calls from Web Workers, `navigator.sendBeacon()`, `EventSource` and `WebSocket` can't carry the header. The gateway routes them by their url alone.

Learn more about middleware in the [gateway](/documentation/gateway) section.

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
