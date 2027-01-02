---
name: fragment-csp
description: 'Generate or audit Content Security Policy and framing headers for a web-fragments setup, so X-Frame-Options or frame-ancestors do not block the reframed iframe, which runs the scripts of a fragment. Use when fragments fail to load due to CSP or when hardening headers.'
argument-hint: '[context]'
---

Generate or audit Content Security Policy headers for a web-fragments setup. Context: $ARGUMENTS

## How web-fragments uses iframes

Two kinds of iframes are involved. Always say which one you mean:

- the **reframed iframe**: the hidden iframe that `<web-fragment>` creates to run the fragment's JavaScript
- **nested iframes**: iframes in the fragment's own content, such as a payment form or a video

The reframed iframe:

- Its `src` is the fragment's URL on the **host app's own origin**, so it is same-origin with the host page.
- `<web-fragment>` adds `?__wf=reframed` to that URL. The gateway recognizes the request by this marker, its `Sec-Fetch-Dest: iframe` header and a matching `routes.navigations` entry, and answers with a tiny stub document (`<title>Web Fragments: reframed</title>`) instead of forwarding to the fragment endpoint. The fragment endpoint's own response headers never apply to it.
- `fragmentRealmHeaders` in `registerFragment()` (`iframeHeaders` before it was renamed, which still works until 1.0) adds or overrides headers on that stub response.
- If the stub can't be framed, or a different document loads, reframed throws `Fragment realm init error!` in the browser console and names the likely cause (missing route pattern, or `X-Frame-Options: DENY`).

So what matters is what the **host app's origin** sends for the request of the reframed iframe, and what the **host page's** CSP allows.

The requests of nested iframes don't have the marker. If one matches `routes.navigations`, the gateway passes it on to the fragment endpoint, whose headers apply. `fragmentRealmHeaders` doesn't.

## Step 1 — Find existing CSP configuration

Search for:

- `Content-Security-Policy` and `X-Frame-Options` headers set by app-wide middleware, Worker responses, reverse proxies, or `_headers` files (these can be added to the gateway's stub response after the gateway runs)
- `fragmentRealmHeaders`, or the deprecated `iframeHeaders`, in `registerFragment()` calls
- `<meta http-equiv="Content-Security-Policy">` in the app shell HTML

## Step 2 — Audit for web-fragments compatibility

**Blockers on the stub response for the reframed iframe (fragment routes on the host origin):**

- `X-Frame-Options: DENY` — use `SAMEORIGIN`, or don't send it for requests with `__wf=reframed` in the query
- `Content-Security-Policy: frame-ancestors 'none'` — use `frame-ancestors 'self'`

**Blockers in the host page's CSP:**

- `frame-src` (or `child-src`, or `default-src` when neither is set) must allow `'self'`, since the reframed iframe is same-origin. It must also allow the origins of the fragment's nested iframes, since these are in the host page's DOM
- `script-src` must allow the fragment's scripts: their origins if they load from a CDN, and `'unsafe-inline'` or nonces/hashes if the fragment uses inline scripts (common with SSR frameworks)
- `style-src` must allow the fragment's styles, since they are moved into the host page

## Step 3 — Generate recommended headers

For the **host app shell** (and so for pierced fragment content):

```
Content-Security-Policy:
  default-src 'self';
  script-src 'self' 'unsafe-inline' <fragment-asset-origins>;
  style-src 'self' 'unsafe-inline' <fragment-asset-origins>;
  frame-src 'self';
  frame-ancestors 'self';
```

For the **stub document of the reframed iframe**, if an app-wide policy is stricter, relax it only for fragment routes, for example via `fragmentRealmHeaders`:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.products',
	routes: { navigations: ['/products/:_*'] },
	endpoint: 'https://products.example.com',
	fragmentRealmHeaders: {
		'X-Frame-Options': 'SAMEORIGIN',
		'Content-Security-Policy': "frame-ancestors 'self'",
	},
});
```

## Step 4 — Apply fixes

Apply fixes directly using the Edit tool:

- For Node/Express: modify the response headers middleware
- For Cloudflare Workers: modify the Response constructor in the fetch handler
- For `_headers` files: edit directly

Report what changed and verify no other CSP directives were inadvertently loosened or tightened.
