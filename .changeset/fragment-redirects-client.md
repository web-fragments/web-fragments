---
'web-fragments': patch
---

fix(elements): follow redirects returned by the fragment endpoint when a fragment is fetched in the browser

Since the gateway passes fragment redirects through to the browser, `<web-fragment>` received the redirect target's content but kept the original URL, so the fragment's `location` didn't match what its server rendered. A `<web-fragment>` that fetches its content in the browser (an unbound fragment, or a bound fragment that wasn't pierced, for example after a client-side navigation or with `piercing: false`) now behaves like an iframe or the browser following a redirect:

- If the redirect target is still served by the same fragment, the fragment's `location` is replaced with the redirect target, without a new history entry. For a bound fragment this updates the host's `location` too, and dispatches `popstate` on the host window, just like the fragment calling `history.replaceState()`. The `src` attribute of an unbound fragment keeps its original value, like an iframe's `src` attribute.
- If the redirect target is served by the app shell, another fragment, or another origin, a bound fragment navigates the host to it with `location.replace()`, and an unbound fragment shows an error, since it can't navigate the host.

Pierced fragments are unchanged: the gateway still renders a fragment fetch error when the fragment endpoint redirects a request it is piercing.

Additionally, `history.replaceState()` in an unbound fragment now updates the fragment's own history stack, so `history.back()` and `history.forward()` no longer restore the location from before the `replaceState()` call.
