---
name: fragment-csp
description: 'Generate or audit Content Security Policy and framing headers for a web-fragments setup, so X-Frame-Options or frame-ancestors do not block the iframe isolation model. Use when fragments fail to load due to CSP or when hardening headers.'
argument-hint: '[context]'
---

Generate or audit Content Security Policy headers for a web-fragments setup. Context: $ARGUMENTS

## How web-fragments uses iframes

Each fragment runs its JavaScript in a hidden iframe created by reframed (the JS isolation layer of `<web-fragment>`):

- The iframe's `src` is the fragment's URL on the **host app's own origin**, so the iframe is same-origin with the host page.
- The gateway recognizes that request by its `Sec-Fetch-Dest: iframe` header and a matching `routePatterns` entry, and answers with a tiny stub document (`<title>Web Fragments: reframed</title>`) instead of forwarding to the fragment endpoint. The fragment endpoint's own response headers never apply to the iframe.
- `iframeHeaders` in `registerFragment()` adds or overrides headers on that stub response.
- If the stub can't be framed, or a different document loads, reframed throws `Reframed IFrame init error!` in the browser console and names the likely cause (missing route pattern, or `X-Frame-Options: DENY`).

So what matters is what the **host app's origin** sends for the iframe request and what the **host page's** CSP allows.

## Step 1 — Find existing CSP configuration

Search for:

- `Content-Security-Policy` and `X-Frame-Options` headers set by app-wide middleware, Worker responses, reverse proxies, or `_headers` files (these can be added to the gateway's stub response after the gateway runs)
- `iframeHeaders` in `registerFragment()` calls
- `<meta http-equiv="Content-Security-Policy">` in the app shell HTML

## Step 2 — Audit for web-fragments compatibility

**Blockers on the iframe stub response (fragment routes on the host origin):**

- `X-Frame-Options: DENY` — use `SAMEORIGIN`, or don't send it for requests with `Sec-Fetch-Dest: iframe`
- `Content-Security-Policy: frame-ancestors 'none'` — use `frame-ancestors 'self'`

**Blockers in the host page's CSP:**

- `frame-src` (or `child-src`, or `default-src` when neither is set) must allow `'self'`, since the iframe is same-origin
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

For the **iframe stub**, if an app-wide policy is stricter, relax it only for fragment routes, for example via `iframeHeaders`:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.products',
	routePatterns: ['/products/:_*'],
	endpoint: 'https://products.example.com',
	iframeHeaders: {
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
