---
'web-fragments': minor
---

feat(gateway): add the `exportNamedIframes` fragment option, which makes scripts such as Stripe.js work inside a fragment

Browsers leave iframes in a shadow root out of `window.frames`, so a nested iframe (one that a fragment inserted) couldn't find itself in `window.parent.frames`. Stripe.js checks exactly that in each of its iframes (`window.parent.frames[window.name] === window.self`), so a Stripe payment form inside a fragment never rendered (`IntegrationError: ... Element didn't mount normally.`).

A fragment opts in with its gateway config:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.checkout',
	// ...
	exportNamedIframes: true, // the checkout uses Stripe.js
});
```

The named nested iframes (those with a `name` attribute) of such a fragment then live in the light DOM of `<web-fragment>`, and a `<slot>` renders each one where the fragment inserted it, so they are frames of the page. The fragment can still look them up by name, and messages it sends that way come from the iframe's parent:

```js
// in the fragment
window.frames['payment-frame'].postMessage({ type: 'init' }, 'https://payments.example');
// in the iframe, event.source === window.parent
```

The code for this is loaded only for fragments that opt in. The fragment's stylesheets no longer match its named iframes, their `parentNode` is `<web-fragment>`, and in pierced html they load twice; see https://web-fragments.dev/documentation/reframing#iframes-inside-a-fragment for all side effects.

Fragments that don't set the option are unchanged, except that the first named cross-origin iframe such a fragment loads logs a console warning that points to the option. Set `exportNamedIframes: false` to silence it.
