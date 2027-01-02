---
name: gateway-config
description: 'Review or generate a web-fragments FragmentGateway configuration, flagging deprecated fields, missing error handlers, and middleware ordering issues. Use when setting up or changing registerFragment, getWebMiddleware, or getNodeMiddleware.'
argument-hint: '[what to review or generate]'
---

Review or generate the FragmentGateway configuration for this project. Arguments: $ARGUMENTS

## What to do

Search the project for existing gateway configuration:

- Look for `new FragmentGateway(` calls
- Look for `registerFragment(` calls
- Look for `getWebMiddleware(` or `getNodeMiddleware(` calls
- Look for Cloudflare Workers entry points (`export default { fetch`) or Express/Connect server files

If no gateway exists, generate one (ask the user which deployment target: Cloudflare Workers/Pages or Node/Express).

## Configuration review checklist

For each registered fragment, check and flag:

**Required fields:**

- [ ] `fragmentId` is present, unique across all registrations, and starts with a domain in reverse order, such as `com.example.cart`, or with `test.` in demos and tests. An id without a dot, such as `cart`, logs a warning and will be an error in 1.0, see https://web-fragments.dev/documentation/naming-fragments
- [ ] The fragment uses `routes: { navigations, assets }`, not the deprecated `routePatterns` (the gateway warns about it, and a config with both throws). `navigations` lists the pages that show the fragment; `assets` lists only files outside `/__wf/<fragmentId>/`, and never a catch-all such as `/:_*` (it throws). `routes` can be empty if the fragment only needs its own directory, for example for an old id that stays registered during a rename. The fragment's own `fetch()` and XHR calls need no pattern. Patterns use valid URL Pattern syntax (e.g. `/path/:param`, `/path/:_*` for catch-all). At most one parameter per path segment can match any text (`/:from([^\\/\\-]+)-:to`, not `/:from-:to`), and only one part can match several path segments, see https://web-fragments.dev/documentation/gateway#route-patterns
- [ ] `endpoint` is set (not the deprecated `upstream`)

**Deprecated fields (warn and suggest migration):**

- `upstream` → rename to `endpoint`
- `prePiercingClassNames` → rename to `piercingClassNames`
- `onSsrFetchError` → rename to `onEndpointFetchError`
- `prePiercingStyles` on `FragmentGatewayConfig` → rename to `piercingStyles`

**Header forwarding:**

- [ ] If the fragment sets response headers that the host app needs (e.g. `Cache-Control`, custom fragment headers, `Set-Cookie`), they must be listed in `forwardFragmentHeaders`
- [ ] `fragmentRealmHeaders` is only needed for custom headers, such as a CSP, for the fragment realm, where the fragment's scripts run. Headers of the fragment's own response belong in `forwardFragmentHeaders`
- [ ] The deprecated `iframeHeaders` isn't used: rename it to `fragmentRealmHeaders`

**Endpoint error handling:**

- [ ] `onEndpointFetchError` is present — without it, a failed fragment is replaced by a generic error message (fetch details in `development` mode)
- [ ] The returned `response` has `content-type: text/html`
- [ ] If `overrideResponse: true` is used, the error response replaces the entire page (useful for auth redirects)

**Middleware placement:**

- [ ] For Express/Connect: `app.use(getNodeMiddleware(...))` must come BEFORE static file middleware and route handlers
- [ ] For Cloudflare Workers: `getWebMiddleware` wraps the `ASSETS.fetch` call, and `next()` fetches the request it is given: `middleware(request, (shellRequest = request) => env.ASSETS.fetch(shellRequest))`
- [ ] `mode` isn't `'development'` in deployed environments: it shows visitors the details of fragment errors. The default is `'production'`, but up to `web-fragments` 0.8 it was `'development'`, so pass `mode: 'production'` there
- [ ] On Node.js 22, `urlpattern-polyfill` is installed: the gateway loads it to match route patterns, since Node.js 22 has no built-in `URLPattern` (Node.js 24+, Cloudflare Workers, Deno and Bun don't need it). Without it, requests fail with an error that says to install it

**Piercing styles:**

- [ ] `piercingStyles` is HTML that the gateway appends to the app shell's `<head>`, so the CSS must be wrapped in a `<style>` element
- [ ] The selector targets `web-fragment-host[data-piercing="true"]` for pre-piercing layout (positioning, z-index) so the fragment appears in the correct place before portaling completes
- [ ] Styles are scoped enough not to affect non-fragment elements

## Output

Report findings as a prioritized list:

1. **Errors** — things that will definitely break (missing required fields, deprecated fields still in use)
2. **Warnings** — things that may cause subtle issues (missing `onEndpointFetchError`, unscoped piercing styles)
3. **Suggestions** — optional improvements (adding `forwardFragmentHeaders`, tightening route patterns)

If the user asked to fix issues, apply them directly with the Edit tool. Show a diff summary of what changed.
