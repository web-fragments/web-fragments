# Request routing

How the gateway decides which fragment, if any, serves a request, and why. Read this before you change `matchRequestToFragment()`, `identifyRequestType()`, the `routes` config, or anything that decides where a request goes.

- **Users read:** [Routes](https://web-fragments.dev/documentation/gateway/#routes) in the docs
- **Discussed in:** [RFC 367](https://github.com/web-fragments/web-fragments/discussions/367), which builds on [RFC 362](https://github.com/web-fragments/web-fragments/discussions/362) (the `/__wf/` directory)
- **Code:** `packages/web-fragments/src/gateway/`, see the [code map](#code-map)
- **Related specs:** [Fragment ids and urls](fragment-urls.md), for `/__wf/<id>/`, and Request tagging, for requests that can't carry a header (`request-tagging.md`, in [#504](https://github.com/web-fragments/web-fragments/pull/504))

## Summary

**A request belongs to the fragment that made it, whatever its path.** A fragment should work the same on its own server and inside an app shell: on its own, `fetch('/api/items')` reaches the fragment's server, so inside an app shell it reaches the fragment's server too. Two fragments on one page can both call `/api/items`, and each reaches its own.

Only the requests that can't say who made them need patterns. A fragment's data requests always say it, in a header or in their url, so they need none ([Why there's no data list](#why-theres-no-data-list)). A fragment's files and apis are in its own directory, `/__wf/<fragmentId>/` ([Fragment ids and urls](fragment-urls.md)), so that leaves its pages:

```ts
gateway.registerFragment({
	fragmentId: 'com.example.shop',
	endpoint: 'https://shop.example.com',
	// its files and apis are in /__wf/com.example.shop/, which needs no pattern
	routes: { navigations: ['/shop/:_*'] },
});
```

Only files that can't move into the directory yet need `assets`, with their old path, for example `assets: ['/shop-static/:_*']`.

## Rules

These have to stay true.

1. **The directory comes first.** Everything under `/__wf/<id>/` goes to the fragment with that id, whoever asks, and an unknown id gets a `404` ([#531](https://github.com/web-fragments/web-fragments/pull/531)).
2. **A fragment's own `fetch()` and `XMLHttpRequest` calls go to that fragment**, whatever their path. reframed tags them with `X-Web-Fragment-Id` ([#363](https://github.com/web-fragments/web-fragments/pull/363)), and the gateway trusts the tag for this.
3. **Everything else goes by its path, and by its type.** Pages and the fragment's html use `navigations`; files, and calls that aren't tagged, use `assets`.
4. **No pattern can take another party's files.** An `assets` pattern that matches every path throws in `registerFragment()`, because nothing says who made an asset request. So does a pattern in `routes` under another fragment's directory or a reserved url under `/__wf/`, which `routePatterns` only warns about.
5. **The response names the headers that routed it in `Vary`**, so that caches that honor `Vary` keep the answers apart.
6. **`routePatterns` routes as it always did** until 1.0, with a deprecation warning. Rule 2 applies only to fragments that don't use it.
7. **The Node.js middleware and `getWebMiddleware()` agree.** Both compute the request type with the same function before they match.
8. **Fragments don't send requests to each other.** A fragment's call into another fragment's directory still reaches it in 0.9, with a warning once per pair, and will be a `400` in 1.0. Two registrations with the same `endpoint` are one app under two ids, which knows only one directory, so they're exempt. Files that `<script>` and `<link>` load carry no header, so they're never affected.
9. **Every id that a request names is registered.** A call or soft navigation that names an unknown id gets a `404`, like an unknown id in the path. While any fragment of the gateway uses `routePatterns`, it's routed by its path instead, with a warning once per id, and becomes a `404` in 1.0.

## How a request is routed

```mermaid
flowchart TB
  request["Request"] --> directory{"Path is<br>/__wf/&lt;id&gt;/… ?"}
  directory -- yes --> known{"Is a fragment<br>registered with this id?"}
  known -- yes --> dirFragment["That fragment"]
  known -- no --> notFound["404"]
  directory -- no --> tagged{"fetch() or XHR, tagged<br>with a registered id<br>that uses routes?"}
  tagged -- yes --> own["That fragment,<br>whatever the path"]
  tagged -- no --> kind{"Request type"}
  kind -- "page load, iframe,<br>fragment html" --> nav["Match routes.navigations<br>and routePatterns"]
  kind -- "file, untagged call" --> assets["Match routes.assets<br>and routePatterns"]
  nav --> pick{"Matches"}
  assets --> pick
  pick -- one --> matched["That fragment"]
  pick -- several --> header["The one in X-Web-Fragment-Id,<br>or else the first registered"]
  pick -- none --> shell["App shell"]
```

| Request                                                     | Type (`identifyRequestType()`) | Matched with                                    |
| ----------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| A page load                                                 | `navigation`                   | `navigations`                                   |
| A page load under `/__wf/<id>/`                             | `fragment-page`                | the directory                                   |
| the reframed iframe, and nested iframes                     | `iframe`                       | `navigations`                                   |
| `<web-fragment>` loads the fragment's html                  | `soft-navigation`              | `navigations`                                   |
| A fragment's `fetch()` or XHR                               | `data`, with the header        | the fragment that made it                       |
| A `fetch()` without the header: app shell, Web Worker, tool | `data`, without it             | `assets`                                        |
| Scripts, styles, images, fonts, `<link rel=preload>`        | `asset`                        | `assets`                                        |
| WebSocket, `EventSource`, `sendBeacon()`                    | `asset` or `data`              | `/__wf/_/request/<id>/` ([#504][504]), `assets` |

[504]: https://github.com/web-fragments/web-fragments/pull/504

### Requests without `Sec-Fetch-Dest`

Browsers send no `Sec-Fetch-*` headers to an origin that isn't potentially trustworthy, such as a staging host on plain `http:` ([Fetch Metadata §3](https://w3c.github.io/webappsec-fetch-metadata/#fetch-integration)), and Safari sends none before 16.4. `identifyRequestTypeFromHeaders()` then falls back to what it can see:

1. `X-Fragment-Mode: embedded`: a `soft-navigation`, which only reframed sends.
2. `X-Web-Fragment-Id`: `data`, a tagged call.
3. reframed's marker in the url, `__wf=reframed`: an `iframe`, so that the reframed iframe gets the stub. The browser loads it with the `Accept` header of a page load, so without this rule it would get the whole pierced page, whose fragments would then start again inside it.
4. A `GET` or `HEAD` whose `Accept` lists `text/html`: a `navigation`. Browsers send that for page loads, and `fetch()` doesn't by default.
5. Anything else: an `asset`.

Before `routes`, such a page load counted as an asset. It still matched, because `routePatterns` applies to every type, but it got the fragment's raw html instead of the pierced app shell.

## Why it works this way

### The fragment that made a request owns it

RFC 367 first proposed three lists, with a `data` list for the fragment's api paths, and an error when a tagged call matched another fragment's `data` patterns. On 2026-12-22 the RFC moved to rule 2, after the WebSocket RFC ([#406](https://github.com/web-fragments/web-fragments/discussions/406)) showed that a call can be routed by who made it:

- **A fragment runs standalone.** On its own server, all of its calls reach that server. A fragment that reached the app shell's `/api/user` when embedded couldn't be developed without the app shell. A fragment that needs the app shell's data gets it through its own server, or from the app shell through messaging.
- **Frameworks fetch data from page urls**, such as React Router's `/shop/item.data` or Next.js's `/shop/item?_rsc=…`. With rule 2 they work without a pattern.
- **Siblings can't collide.** Two fragments with an `/api/items` each reach their own server.
- **No error for a header that contradicts the path.** There's nothing left to contradict, for `fetch()` and XHR.

### Only fragments with `routes` get rule 2

An app with `routePatterns` today may rely on a fragment's call reaching the app shell, for example for a session endpoint. Rule 2 would send it to the fragment instead. So the new rule comes with the new config, and `routePatterns` keeps routing by path. The deprecation warning links to the migration guide, which says what changes.

A fragment with neither key gets rule 2 too: it's a new config, not a deprecated one. It then gets its directory and its own calls, which is all that a fragment that follows the recommended setup needs before it has pages of its own.

### Two lists, not one

A page url and a file url behave differently. A page load of a `navigations` url gets the app shell with the fragment pierced into it, and a file should never. Keeping the lists apart lets a fragment own `/shop/:_*` as pages, while the app shell keeps serving `/shop/logo.svg`, or the other way around. Without a type, a pattern had to do both, which is why apps used to add a second prefix for files, outside the pages.

### Why there's no data list

Every data request of a fragment says which fragment made it, so the gateway needs no pattern to find the fragment:

- **`fetch()` and `XMLHttpRequest`** carry the `X-Web-Fragment-Id` header, which `<web-fragment>` adds to the fragment's same-origin calls ([#363](https://github.com/web-fragments/web-fragments/pull/363)).
- **WebSocket, `EventSource` and `sendBeacon()`** can't carry a header. [#504][504] puts the id into their url instead, in the path (`/__wf/_/request/<id>/…`) or in the query param `__wf-fragment-id`, and the gateway removes it before the request reaches the fragment. Until #504 lands, they use urls in the fragment's directory, which need no pattern either.
- **Web Workers are the exception.** A Worker's calls aren't tagged yet ([#447](https://github.com/web-fragments/web-fragments/issues/447)), so they use the fragment's directory or an `assets` pattern, like files.

A `data` list would only be needed for calls that can't say who made them, and those can't be told apart from files by anything else either, so they go by `assets`. The first version of RFC 367 had `routes.data`, see the design log.

### Catch-all `assets` patterns throw

Nothing tells the gateway who requested a script or an image. An `assets` pattern such as `/:_*` would send every file of the app shell and of every other fragment to one fragment. As a `navigations` pattern, `/:_*` is fine: an app whose every page shows the same fragment, such as a footer, is common. `isCatchAllPattern()` recognizes the usual spellings of "every path" (`/:_*`, `/*`, `*`, `/:path+`, `/(.*)`, `/:_(.*)`), not every pattern that could match everything. It's a guard against the common mistake, not a proof. A pattern with search params, such as `/:_*?fragment=shop`, doesn't match every request, so it's allowed.

### Unknown ids get a `404`, unless `routePatterns` is in use

The documented way to show a fragment twice is an unbound copy with the same `fragment-id`, or a second registration (the elements page, "Showing a fragment more than once", [#412](https://github.com/web-fragments/web-fragments/issues/412)). So an id that isn't registered is a mistake in the page or the config, and the gateway can't know which fragment the request is for. Routing it by its path could send a fragment's call to the app shell or to another fragment, where it fails in a way that's hard to trace. A `404` that names the id says what to fix, and `<web-fragment>` fires an `error` event when its soft navigation gets one.

No released version has `routes`, so nobody relies on the old behavior there. Apps that upgrade still have `routePatterns`, and some show a second copy under an unregistered id, which worked by path. So while any fragment of the gateway uses `routePatterns`, such requests keep going by their path, with a warning once per id, and the `404` starts once all fragments use `routes`, and in 1.0. The warning replaces the one about several matching fragments, which would only repeat the point.

Only calls and soft navigations carry the header, so only they are checked, and requests under `/__wf/<id>/` go by their path. `matchRequestToFragment()` returns null for such a request, as for one that the app shell serves; the middleware tells them apart with the internal `isUnknownFragmentRequest()`, and the Node.js pre-match hands these requests over, so that they don't reach the app shell. The `404` varies on the same headers as a fragment's call, so a browser doesn't reuse it for the app shell's or another fragment's request for the same url. Piercing several copies of one fragment is [#413](https://github.com/web-fragments/web-fragments/issues/413).

### Fragments don't call each other

A fragment's call into a sibling's directory breaks the encapsulation that lets teams deploy on their own: the caller then depends on the sibling's urls. This was decided on 2026-12-10, in RFC 367, as a warning in 0.9 and an error in 1.0. The `400` fits a request that the client shouldn't have sent, as Natalia and Jeff pointed out in the review. A `500` would page the wrong people, and make CDNs retry. The check compares `endpoint`s, so that one app registered under two ids, to show it twice or to rename it, isn't flagged: its build knows only one directory.

## Caching

One url can now have a different answer for each fragment, and for the app shell. Rule 5 covers caches that honor `Vary`, which includes every browser:

| Response                                | `Vary`                                                               |
| --------------------------------------- | -------------------------------------------------------------------- |
| A fragment's `fetch()` or XHR (`data`)  | `sec-fetch-dest`, `x-fragment-mode`, `x-web-fragment-id`             |
| The app shell's answer to a `fetch()`   | `sec-fetch-dest`, `x-web-fragment-id`, added to the app's own `Vary` |
| A pierced page, and the fragment's html | `sec-fetch-dest`                                                     |
| An asset                                | `sec-fetch-dest`, since a page load of its url gets the app shell    |

The app shell's answer needs both: without `x-web-fragment-id`, a browser that cached the app shell's `/api/items` serves it to a fragment's `fetch('/api/items')`, and without `sec-fetch-dest`, Chromium and Firefox serve the app's cached `fetch('/shop/x')` to a later page load of `/shop/x`, which then has no fragment. @anfibiacreativa found the second case in the review of #567; `test/playground/app-shell-cache/` reproduces it. On Node.js the app writes its response itself, after `next()`, so `getNodeMiddleware()` adds the names when the head is written, and merges them into a `Vary` that the app passes to `writeHead()`. The gateway never adds `Cache-Control: private`: what the app chose stays, as #559 asks.

Many CDNs ignore `Vary` beyond `Accept-Encoding`, as [@Jefftopia](https://github.com/Jefftopia) and [@anfibiacreativa](https://github.com/anfibiacreativa) pointed out in the RFC. On such a CDN, a fragment's call and the app shell's call to the same url can get each other's cached answer. The docs tell users to keep such urls out of a shared cache, or to serve the fragment's calls from its directory, which is one url per fragment. A config option for `Vary`, with presets per platform, is [#559](https://github.com/web-fragments/web-fragments/issues/559). A missing `Sec-Fetch-Dest` makes `Accept` part of the decision for page loads. `Accept` isn't in `Vary`, because it would split every cached page by browser. This matters only on a plain `http:` origin, which no production CDN should serve.

## Security

Anyone can send `X-Web-Fragment-Id`, so **every path of a fragment's server that uses `routes` is reachable through the gateway**, not only the listed ones. That's the same as deploying the fragment on its own, which is how fragments are meant to be built, but a server that was private behind a narrow `routePatterns` list isn't private anymore. The docs say so where `routes` is introduced. The header doesn't let anyone reach the app shell's paths or another fragment's server: it only ever picks the fragment that it names.

## Known limits

- **The first registered fragment wins** when several fragments' patterns match. Pattern specificity is a `TODO` in `#findFragment()`, as it was before `routes`.
- **Nested iframes can't be told from page loads without `Sec-Fetch-Dest`.** Only the reframed iframe marks its url. On a plain `http:` origin, a nested iframe counts as a page load, and gets the pierced app shell if its url is in `navigations`. Use `https:`, or `localhost`, where browsers send the header, or give the nested iframe a url in the fragment's directory.
- **Redirects between fragments.** A same-origin redirect keeps `X-Web-Fragment-Id`, so a redirected call still reaches the fragment that made it, and a redirected html request is matched with `navigations` as before. Requests tagged in the url instead lose the tag on a redirect; that's [#504](https://github.com/web-fragments/web-fragments/pull/504)'s to handle.
- **A fragment's `fetch()` of a url that the app serves as a file can get the app's cached file.** After the app's `<img src="/logo.svg">`, Chromium and Firefox answer a fragment's `fetch('/logo.svg')` from the cache, though the gateway would send it to the fragment. `Vary: Sec-Fetch-Dest` on every answer of the app shell would fix it, but we chose not to: it puts `Vary` on the app's own pages and files, and some shared caches, such as Firebase App Hosting, may then stop caching them, while Railway and Azure Front Door ignore `Vary` anyway ([#559](https://github.com/web-fragments/web-fragments/issues/559)). The docs tell fragments to serve their calls from their directory instead.
- **`routePatterns` and `routes` can't be combined** in one config. The gateway throws, because the two route tagged calls differently.

## Code map

| File                                        | What it does                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `src/gateway/fragment-gateway.ts`           | `FragmentConfig#routes`, `checkRoutes()`, `isCatchAllPattern()`, `routeTypeOf()`, `#findFragment()` |
| `src/gateway/request-type.ts`               | `identifyRequestType()` and `identifyRequestTypeFromHeaders()`, with the `Sec-Fetch-Dest` fallback  |
| `src/gateway/middleware/web.ts`             | computes the type before it matches, adds `Vary`                                                    |
| `src/gateway/middleware/node.ts`            | `matchNodeRequestToFragment()` computes the same type from Node.js headers                          |
| `src/elements/reframed/`                    | tags same-origin `fetch()` and XHR calls with `X-Web-Fragment-Id`                                   |
| `test/gateway/routes.spec.ts`               | the rules above, on Node.js and with `getWebMiddleware()`                                           |
| `src/gateway/request-type.spec.ts`          | the type of each request, also without `Sec-Fetch-Dest`                                             |
| `test/playground/fragment-request-tagging/` | a fragment's call to a path outside its routes reaches it, in every browser                         |
| `test/playground/app-shell-cache/`          | a page load doesn't get the app shell's cached answer to a `fetch()` of the same url                |

## Changing it

- Run `pnpm test:unit` and `pnpm test:gateway`. Both middlewares run the same tests in `routes.spec.ts`: a change that passes for one and not the other breaks rule 7.
- A change to which type a request gets changes which list it's matched with. Check `request-type.spec.ts` and the table above, and run the playground in all browsers, in both piercing modes.
- A new list in `routes` is new public API, and needs sign-off. Prefer a rule that needs no list, as rule 2 does.

## Open questions

1. **Piercing several copies of one fragment**: [#413](https://github.com/web-fragments/web-fragments/issues/413).
2. **Web Workers.** A Worker's `fetch()` carries no header ([#447](https://github.com/web-fragments/web-fragments/issues/447)), so its calls need the directory or an `assets` pattern today.
3. **`Vary` on CDNs that ignore it**: [#559](https://github.com/web-fragments/web-fragments/issues/559).

## Design log

The newest entry comes first. Add one when the design changes.

### 2027-01: `sec-fetch-dest` in the `Vary` of the app shell's answers to calls

The app shell's answer to a `fetch()` or XHR varied only on `x-web-fragment-id`. Chromium and Firefox then served the app's cached `fetch('/shop/x')` to a later page load of `/shop/x`, which needs the pierced page. The answer now varies on `sec-fetch-dest` too. Found by @anfibiacreativa in the review of #567. Tried and dropped:

- **`sec-fetch-dest` in the `Vary` of every answer of the app shell**, also its pages and files. It would also keep a fragment's `fetch()` from getting the app's cached image at the same url, but some shared caches may stop caching the app's files with it. That case is a known limit instead.

### 2027-01: `routes`, and the fragment owns its calls ([RFC 367](https://github.com/web-fragments/web-fragments/discussions/367))

Added `routes: { navigations, assets }`, routed tagged calls to the fragment that made them, deprecated `routePatterns`, and gave requests without `Sec-Fetch-Dest` a type from their other headers. Tried on the way, and dropped:

- **A `data` list of api paths**, matched only for calls tagged with the fragment's own id (the RFC's first draft, 2026-12-10). It kept the app shell reachable from fragments, which a standalone fragment can't rely on, and it broke a tagged `fetch()` of a file in the fragment's `assets` folder, as Natalia found.
- **An error for a tagged call that matched another fragment's patterns**, first a warning in 0.9, then a `500` or `400` in 1.0. With calls routed by their tag, no call can match the wrong fragment's patterns. Only the directories still name a fragment in the path, so the warning, and the `400` in 1.0, stay for calls into a sibling's directory (rule 8).
- **Printing the equivalent `routes` in the deprecation warning.** For `routePatterns: ['/:_*']` it suggested an `assets` pattern that `registerFragment()` rejects. The warning is short now, and links to the migration guide.
- **A warning for everyone, then a `404` in 1.0, for an unknown id in the header.** It would have kept the mistake working, and hard to trace, in apps that never used the old behavior. The `404` applies now wherever no fragment uses `routePatterns`, so only apps that upgrade keep the warning.
- **A special error for `routes.data`.** That option never shipped, so the error for an unknown key is enough.
- **`Cache-Control: private` on every response that was routed by a header**, suggested in the review. It would stop caching a fragment's cacheable api responses in browsers too. `Vary` is enough where it's honored, and a config option for the rest is #559.
- **A url of its own for the fragment's html**, so that `navigations` would only ever serve page loads. It's a good idea, and it fits next to `/__wf/_/realm/<id>`, but it changes reframed and the gateway together, so it's left for later.

### Before: `routePatterns` only

Each fragment had one list of patterns for every kind of request. A fragment's files needed a prefix of their own, such as `/_fragment/shop/:_*`, a fragment's calls to an api had to be listed one by one, and two fragments couldn't use the same api path. [#351](https://github.com/web-fragments/web-fragments/pull/351) let `X-Web-Fragment-Id` break ties between fragments whose patterns matched the same path, which is still how ties are broken.
