---
name: init-fragment
description: 'Scaffold a new web fragment end to end: gateway registration, app shell placeholder, and fragment HTML stub. Use when adding a new fragment to an app that uses (or will use) the web-fragments package.'
argument-hint: '[fragment-id] [route-pattern]'
---

Scaffold a new web-fragment end-to-end. Work through the following steps:

1. Ask the user (or infer from $ARGUMENTS) for:

   - `fragmentId` — a domain the user controls in reverse order, plus the fragment's name, e.g. `com.example.user-profile`. Derive it from the ids of fragments that the gateway already has, or ask for the domain. Without a domain, use `test.<name>`, e.g. `test.user-profile`, and tell the user to rename it before other teams use the fragment. Only lowercase letters, digits, `-` and `.`. See https://web-fragments.dev/documentation/naming-fragments
   - `name` — the last part of the id, e.g. `user-profile`
   - `routes.navigations` — the pages that show the fragment, as URL Pattern route patterns, e.g. `/profile/:userId`, `/profile/:_*`. Files and apis under `/__wf/<fragmentId>/` and the fragment's own `fetch()` calls need no pattern
   - Deployment target: `cloudflare` (Cloudflare Workers / Pages) or `node` (Express / Connect)
   - Whether SSR piercing should be enabled (default: yes)
   - `endpoint` — the fragment's origin URL, e.g. `http://127.0.0.1:3001`
   - `piercingClassNames` — optional CSS class names for pre-piercing styling

2. Generate the **gateway registration** block to add to the user's gateway setup file:

For Cloudflare Workers (`web-middleware`):

```ts
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

const gateway = new FragmentGateway({
	piercingStyles: `
    <style>
      web-fragment-host[data-piercing="true"] {
        position: absolute;
        z-index: 9999;
      }
    </style>
  `,
});

gateway.registerFragment({
	fragmentId: '<fragmentId>',
	routes: { navigations: ['<routePattern>'] },
	endpoint: '<endpoint>',
	piercing: true,
	piercingClassNames: ['<name>'],
	onEndpointFetchError: () => ({
		response: new Response('<p><name> is unavailable.</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

const middleware = getWebMiddleware(gateway, { mode: 'production' });

export default {
	fetch(request, env, ctx) {
		// pass on the request the middleware gives next(): for pierced pages it drops conditional headers
		return middleware(request, (shellRequest = request) => env.ASSETS.fetch(shellRequest));
	},
};
```

For Node / Express:

```ts
import { FragmentGateway } from 'web-fragments/gateway';
import { getNodeMiddleware } from 'web-fragments/gateway/node';

const gateway = new FragmentGateway({ piercingStyles: '' });

gateway.registerFragment({
	fragmentId: '<fragmentId>',
	routes: { navigations: ['<routePattern>'] },
	endpoint: '<endpoint>',
	piercing: true,
	onEndpointFetchError: () => ({
		response: new Response('<p><name> is unavailable.</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

// development mode shows the details of fragment errors on the page, so never deploy with it
app.use(getNodeMiddleware(gateway, { mode: process.env.NODE_ENV === 'development' ? 'development' : 'production' }));
```

3. Generate the **app shell HTML** placeholder — the `<web-fragment>` element the host app must include on the routes where this fragment appears:

```html
<web-fragment fragment-id="<fragmentId>"></web-fragment>
```

Leave out `src` for a fragment that owns these routes: it is then a bound fragment that shares `window.location` and history with the host app. Add `src="/<initial-path>"` only to embed an unbound fragment with its own location and history, such as a widget on a page whose route it doesn't own.

Remind the user that `initializeWebFragments()` from `web-fragments` must be called once in the app shell's client-side entry point:

```ts
import { initializeWebFragments } from 'web-fragments';
initializeWebFragments();
```

4. Generate a **fragment HTML stub** that the fragment server should return. Emphasize that for piercing to work correctly, `<html>`, `<head>`, and `<body>` tags are preserved (the gateway rewrites them to `<wf-html>`, `<wf-head>`, `<wf-body>` automatically):

```html
<!doctype html>
<html>
	<head>
		<meta charset="UTF-8" />
		<title><name> fragment</title>
	</head>
	<body>
		<div id="app">
			<!-- <fragmentId> renders here -->
		</div>
		<script type="module" src="/__wf/<fragmentId>/entry.js"></script>
	</body>
</html>
```

5. Remind the user of key caveats:
   - The gateway middleware must be placed **before** static file serving in the middleware chain.
   - The host app's origin must not send `X-Frame-Options: DENY` or `frame-ancestors 'none'` for the fragment's routes — `<web-fragment>` loads the reframed iframe from there, the hidden same-origin iframe that runs the fragment's JavaScript.
   - The gateway routes everything under `/__wf/<fragmentId>/` to the fragment without a route pattern, with the path unchanged. Serve the fragment's scripts, styles and APIs there.
   - Route patterns use the URL Pattern syntax (`URLPattern`), matched case-insensitively and with an optional trailing slash. Use `/:_*` to match all sub-paths.
   - `endpoint` can also be a function that gets the `Request` and returns an origin string (the gateway adds the path and query), a `Request` to send (for example with another path), or a `Response`. If the origin depends on the request, pick it from a known list.

Output each generated file as a separate fenced code block labelled with where it belongs. If the user has an existing gateway file open or mentioned, insert the `registerFragment` call into it directly using the Edit tool.
