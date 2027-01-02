---
name: debug-fragment
description: 'Diagnose a web-fragments problem: fragment not showing, broken piercing, FOUC, JS isolation (reframed) failures, or CSP and framing blocks. Use when a fragment misbehaves in an app built with web-fragments.'
argument-hint: '[symptom]'
---

Diagnose a web-fragments issue. The user's description (if any): $ARGUMENTS

Work through each category below. For each check, inspect actual project files — do not guess. Skip categories the user's problem clearly does not relate to.

---

## 1. Fragment does not appear at all

**Gateway routing:**

- Does the request URL match the fragment's `routes`? Page loads, iframes and the fragment's html are matched with `routes.navigations`; files and calls without the `X-Web-Fragment-Id` header with `routes.assets`. The fragment's own `fetch()` and XHR calls reach it whatever their path. Everything under `/__wf/<fragmentId>/` goes to the fragment without a pattern. Patterns use the URL Pattern syntax. A common mistake: `/products` does NOT match `/products/123` — use `/products/:_*` to match sub-paths.
- Is `matchRequestToFragment` being reached? Add `console.log` to the middleware to verify.
- Is the middleware placed before static file serving? If Express/Connect serves `index.html` before the fragment middleware runs, the gateway never sees the request.

**Fragment endpoint reachability:**

- Is the `endpoint` URL accessible from the gateway? In local dev, check the port is running.
- Does the fragment endpoint return a 200 for the route? A 404 or 500 triggers `onEndpointFetchError` (or a default error response if that handler is missing).
- Does the browser console show `Fragment realm init error!`? The reframed iframe (the hidden iframe that runs the fragment's JS) loaded something other than the gateway's stub document. Usually the route isn't covered by `routes.navigations`, or the host origin sends `X-Frame-Options: DENY` for it (see section 5).

**Client-side initialization:**

- Is `initializeWebFragments()` called in the host app's client entry point? Without it the elements never upgrade. Calling it again is harmless. If the console warns that this copy of web-fragments didn't register its elements because the page already defines them, the app bundles two copies of `web-fragments`: only the first one is used, so make sure the app loads a single copy.
- Is the `fragment-id` attribute on `<web-fragment>` an exact case-sensitive match to the `fragmentId` in `registerFragment()`?

---

## 2. Piercing not activating (fragment loads but SSR content is missing on first paint)

- Is `piercing: true` set in `registerFragment()`? It defaults to true, but check for an explicit `false`.
- Is the request a hard navigation (`sec-fetch-dest: document`)? Piercing only fires on full-page loads, not fetch/XHR.
- Is HTMLRewriter available? Outside Cloudflare Workers and Bun, the WebAssembly HTMLRewriter from the `@web-fragments/html-rewriter` package is used. Check it is importable and not throwing.
- Does the app shell HTML contain a `<web-fragment fragment-id="...">` placeholder on the matching route? Without it, the gateway appends the `<web-fragment-host>` at the end of `<body>` as a fallback — piercing still works but layout may shift.
- Does the fragment's `endpoint` return HTML with a proper `content-type: text/html` header?

---

## 3. Flash of unstyled content (FOUC) during portaling

- Are `piercingClassNames` defined in `registerFragment()` AND do the corresponding CSS rules exist in `piercingStyles`?
- The `piercingStyles` selector should target `web-fragment-host[data-piercing="true"]` — this applies before portaling. After portaling, the shadow root takes over.
- Are external stylesheets loading asynchronously in the fragment? The portaling process preserves `<style>` elements but external `<link rel="stylesheet">` sheets inserted before portaling may not survive in all browsers (known Safari limitation).
- Is there a visible layout shift because the `<web-fragment>` container has no min-height set? Add a min-height matching the expected fragment height.

---

## 4. Fragment JavaScript not executing / broken behavior

**Reframed context issues:**

- Is the fragment's entry script a `<script type="module">`? Module scripts are correctly deferred and execute in the reframed iframe.
- Is the fragment reading `window.location` and getting the wrong origin? In the reframed context, `window.location` reflects the fragment URL, which is correct. If the fragment is comparing against `window.parent`, that is unexpected — fragments should be self-contained.
- Is the fragment using `document.querySelector` and finding nothing? Within the reframed iframe, `document` refers to that iframe's document. DOM elements are actually in the main frame's shadow root. Use `window.document` consistently rather than global `document` — the reframed context patches them to be equivalent, but third-party libraries may cache a direct reference.
- Is a third-party script failing with a `crossOrigin` or `instanceof` error? The reframed context patches global constructors, but some libraries perform identity checks that bypass the patch. This is a known limitation — report it at https://github.com/web-fragments/web-fragments/issues.

**History / navigation:**

- Is the fragment bound or unbound? A `<web-fragment>` without `src` is bound: its `history.pushState`/`replaceState` calls update the host page's URL and history, and reframed dispatches `popstate` on the host window. If the host app doesn't react, check that the host SPA's router listens to `popstate` events.
- A `<web-fragment>` with `src` is unbound: it keeps its own location and history, so its navigation intentionally doesn't change the host page's URL.

---

## 5. CSP / X-Frame-Options blocking the reframed iframe

- The reframed iframe's `src` is the fragment's URL on the **host app's origin**, and the gateway answers it with a stub document. It recognizes the request by the `?__wf=reframed` that `<web-fragment>` adds to the URL; an iframe request without it comes from a nested iframe of the fragment's own content, and goes to the fragment endpoint. The fragment endpoint's headers don't apply to the stub.
- Check what the host origin sends for that request: app-wide `X-Frame-Options: DENY` or `frame-ancestors 'none'` (from middleware, a proxy, or a `_headers` file) blocks it. Allow `SAMEORIGIN` / `'self'` for fragment routes, for example via `fragmentRealmHeaders` in `registerFragment()`.
- Check the host page's CSP: `frame-src` (or `child-src` / `default-src`) must allow `'self'`.
- Reframed reports a blocked or wrong document in the reframed iframe as `Fragment realm init error!` in the browser console.
- For a full audit, run `/web-fragments:fragment-csp`.

## Output

For each failing check, show:

1. What you found (with file path and line number if applicable)
2. The specific fix
3. Whether the fix can be applied automatically (and apply it if yes)

If you cannot determine the root cause from files alone, list the minimal set of `console.log` statements to add to narrow down the problem, and show exactly where to add them.
