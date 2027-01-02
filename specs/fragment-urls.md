# Fragment ids and urls

How a fragment gets its id and its own urls under `/__wf/`, how the gateway routes them, and why. Read this before you change the syntax of ids, the checks in `registerFragment()`, or anything that uses a url under `/__wf/`.

- **Users read:** [Naming fragments](https://web-fragments.dev/documentation/naming-fragments/) and [A fragment's own directory](https://web-fragments.dev/documentation/gateway/#a-fragments-own-directory) in the docs
- **Discussed in:** [RFC 362](https://github.com/web-fragments/web-fragments/discussions/362)
- **Related specs:** [Request routing](request-routing.md), for how the gateway routes everything outside the directories
- **Code:** `packages/web-fragments/src/fragment-directory.ts` and `src/gateway/`, see the [code map](#code-map)

## Summary

All fragments of a page share the origin of the app shell, and so its urls. Teams that don't know each other have to pick urls and names that never clash. Web Fragments solves this with **one fixed directory, `/__wf/`, and ids that start with a domain that the team owns**, in reverse order:

```text
/__wf/com.example.cart/assets/index-4f2a.js    the fragment com.example.cart
/__wf/com.example.cart/api/items               the same fragment
/__wf/_/…                                      Web Fragments itself
```

The id is the name of the directory, so the gateway needs no configuration to route it, and a wrong id can't go unnoticed.

## Rules

These have to stay true.

1. **The prefix is a constant.** No option changes `/__wf/`.
2. **The id is the directory.** Everything under `/__wf/<id>/` goes to the fragment with exactly that id. Route patterns and the `X-Web-Fragment-Id` header don't count there.
3. **An unknown id gets a `404`**, never the app shell.
4. **The whole directory belongs to the fragment.** Nothing in it is reserved, and the gateway passes its paths on unchanged.
5. **Web Fragments' own urls never look like a fragment's.** They are under `/__wf/_/`, or files directly in `/__wf/`. An id always starts with a letter or digit.
6. **A mistake shows up when the gateway starts**, in `registerFragment()`, as far as it can be found there. What 1.0 rejects warns until then, with "This will be an error in 1.0."

## Who owns which url

| Url                          | Owner         | Notes                                                                                    |
| ---------------------------- | ------------- | ---------------------------------------------------------------------------------------- |
| `/__wf/<id>/…`               | the fragment  | assets, data, pages for its nested iframes                                               |
| `/__wf/<file>`               | Web Fragments | kept for later. Without a slash after the name, it's never a fragment's directory        |
| `/__wf/_/…`                  | Web Fragments | all of its own urls                                                                      |
| `/__wf/<other>/…`            | nobody yet    | names that don't start with a letter or digit, such as `/__wf/~x/`, are kept for later   |
| `/shop`, and all other paths | app shell     | pages. `routes` say which fragments they show, see [Request routing](request-routing.md) |

Three names under `/__wf/_/` have a purpose already, but **nothing serves them yet**, so they get a `404`:

| Name                       | For                                                                                             | Status                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `/__wf/_/client-<hash>.js` | the client script, which the gateway will add to pages                                          | decided, not built: [RFC 361](https://github.com/web-fragments/web-fragments/discussions/361) |
| `/__wf/_/request/<id>/…`   | requests that can't carry the `X-Web-Fragment-Id` header: WebSockets, `EventSource` and beacons | not merged, [#504](https://github.com/web-fragments/web-fragments/pull/504)                   |
| `/__wf/_/realm/<id>`       | the document of the hidden iframe that runs the fragment's scripts                              | not built. Today that iframe loads the page's own url, marked with `?__wf=reframed`           |

## How a request is routed

```mermaid
flowchart TB
  request["Request"] --> directory{"Path is<br>/__wf/&lt;id&gt;/… ?"}
  directory -- yes --> known{"Is a fragment<br>registered with this id?"}
  known -- yes --> fragment["That fragment, with the same path"]
  known -- no --> notFound["404 that names the id"]
  directory -- no --> patterns{"Do the fragments'<br>routes match?"}
  patterns -- "one fragment" --> matched["That fragment"]
  patterns -- "several" --> header["The one in X-Web-Fragment-Id,<br>or else the first one registered"]
  patterns -- none --> shell["App shell"]
```

The directory comes first. [Request routing](request-routing.md) has the rest of the order, such as a fragment's own calls, which need no pattern. If patterns came first, a fragment with a broad pattern such as `/:_*` would take the files of all others.

| Request                         | Result                                                                    |
| ------------------------------- | ------------------------------------------------------------------------- |
| `/__wf/com.example.cart/a.js`   | the fragment `com.example.cart`                                           |
| `/__wf/%63om.example.cart/a.js` | the same: the id is decoded once before it's compared                     |
| `/__wf/COM.example.cart/a.js`   | `404`: ids are case-sensitive, like paths, although route patterns aren't |
| `/__wf//a.js`, `/__wf/_/a.js`   | `404`: no fragment can have these ids                                     |
| `/__wf/client-1234.js`          | by `routes`, like any other path, see [Known limits](#known-limits)       |

## Why it works this way

### A fixed prefix with two underscores

The prefix is part of every fragment's build. If an app could choose its own, a fragment would need a build for each app that embeds it, and changing it would mean deploying all of them at once. With a constant, one rule in a CDN, a firewall or a log filter covers all fragments of all apps.

Two underscores, because apps and frameworks commonly use paths with one, so `/_wf/` is more likely to be taken. `/_fragment/`, which our docs used before, is a generic word, and doesn't say that it's ours. `/.well-known/` is for metadata about a site, and many servers hide or block paths that start with a dot. Without a prefix, `/com.example.cart/` would sit between the pages of the app.

### The id is the directory

Before, each fragment had to repeat its directory as a route pattern in every app. A missing pattern or a typo sent the request to the app shell, and the patterns of another fragment could take it. The directory already names the fragment, so there's nothing left to configure or to get wrong. The cost is that the id is in the fragment's build, and that renaming a fragment takes [some steps](https://web-fragments.dev/documentation/naming-fragments/#rename-a-fragment).

### Reverse DNS

Ids have to be unique without anyone coordinating them. A domain has one owner, and DNS already keeps track of them. Java packages, Android and Apple app ids and Maven all use the same scheme.

| Scheme                      | Example                    | Why not                                                                                                                        |
| --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Short names                 | `cart`                     | two teams pick the same one                                                                                                    |
| Short names with a registry | `cart`                     | someone has to run it, and every team depends on it                                                                            |
| Forward host names          | `cart.example.com`         | as unique, but looks like the server that hosts the fragment, and a group can't claim a prefix such as `com.example.payments.` |
| npm scopes                  | `@example/cart`            | the `/` makes it two path segments, and it's unique only inside npm                                                            |
| Domain and path, or a URI   | `https://example.com/cart` | more than one path segment, or unreadable once encoded                                                                         |
| UUIDs or ULIDs              | `01JF3Z8Q5K…`              | nobody can read them, and they don't say who owns the fragment                                                                 |

The gateway can't check who owns a domain. It can only notice that an id has none, because there is no dot in it. Demos and tests have no domain, so they use `test.`, which [RFC 2606](https://www.rfc-editor.org/rfc/rfc2606) reserves: it can't clash with a real one.

### One id, without an alias

`<web-fragment fragment-id="com.example.checkout.cart">` is long, and a short alias for the page was considered. But with one name in the markup, the gateway, the urls and the logs, there is nothing to map, and nothing to get wrong.

### Our own files

The files that we ship to the browser belong directly in `/__wf/_/`, such as `/__wf/_/client-<hash>.js`, and not in `/__wf/`. One rule for `/__wf/_/` in a CDN or a firewall then covers all of our urls.

There are only a few of them: the client script, and the WebAssembly file of the html rewriter that a Service Worker gateway loads. So they don't need a directory of their own. `client/`, `assets/` and `runtime/` were considered, but no name fitted both files well.

The Service Worker's script isn't a file of ours. It's the app's own script with our gateway in it, and it has to be at the root of the site, because its scope is the directory that it's in. What it loads isn't limited by the scope.

### The syntax of an id

An id has lowercase letters, digits, `-` and `.`. Each part between dots starts and ends with a letter or digit and has at most 63 characters, and the whole id has at most 253.

- **These are the rules of domain names**, so every domain can be part of an id. That's why any part can start with a digit, as in `com.3m.cart`, and so can the id itself.
- **They need no escaping** in a path, an attribute, a header or the name of a directory.
- **Only lowercase**, because paths are case-sensitive and some file systems aren't. `Cart` and `cart` could be two ids on a server, and one directory on a laptop.
- **The lengths are those of DNS**, because an id ends up in urls, headers and directory names, which all have limits of their own.

### A `404` instead of the app shell

Many apps answer every unknown path with their html and a `200`. The browser then reports a script with a wrong MIME type, far away from the cause. The gateway knows that nobody else owns a url in `/__wf/<id>/`, so it can say what's wrong: `No fragment is registered with the id "com.example.nope"`.

An unknown id in the `X-Web-Fragment-Id` header gets a `404` too, unless a fragment of the gateway uses the deprecated `routePatterns`, see [Request routing](request-routing.md).

### The path stays as it is

The gateway doesn't remove `/__wf/<id>` before it sends a request on. The fragment's html and scripts contain these urls anyway, so its build has to know them. With the same paths on both sides, a fragment also works when it's opened directly on its own server.

### Pages in the directory aren't pierced

When someone opens `/__wf/com.example.cart/invoice.pdf` from a link, the response comes from the fragment as it is. The app shell has no page for this url, and what's there is often not html at all. Before, the page showed the raw content of the file inside the app shell, or the app shell's own `404`.

### Several gateways

The `404` also means that a gateway doesn't pass on unknown ids to what's behind it. With a Service Worker in front of a server, the first gateway has to know all fragments. Passing them on would bring back the app shell's html for a wrong id, which is the more common mistake.

## What `registerFragment()` checks

| Config                                                                 | 0.9                        | 1.0   |
| ---------------------------------------------------------------------- | -------------------------- | ----- |
| The id doesn't start with a letter or digit                            | error                      | error |
| The id breaks another rule of the [syntax](#the-syntax-of-an-id)       | warning                    | error |
| The id has no dot, so no domain                                        | warning                    | error |
| The id is registered already. The second registration is ignored       | warning                    | error |
| A route pattern in the directory of another id, where it has no effect | warning, error in `routes` | error |
| A route pattern for a file directly in `/__wf/`, or under `/__wf/_/`   | warning, error in `routes` | error |

Normally a mistake is an error right away, as it is for a pattern in `routes`, which is new. These are warnings first, because most apps have ids such as `cart`, and renaming a fragment takes several deployments. The first row is the exception: an id such as `_` would take the urls of Web Fragments itself, so there's no time in which it could keep working.

An id gets only one warning. `shoppingCart` breaks the syntax and has no domain, but the first message already leads to a new id.

Our own tests and samples turn these warnings into errors, so that an old id can't come back.

## Known limits

- **A broad route pattern gets the files directly in `/__wf/`.** `registerFragment()` warns about a pattern that starts with `/__wf/`, but can't know what `/:_*` is meant for. So if the gateway ever serves such files itself, it has to do that before it looks at the patterns.
- **The browser doesn't check ids.** The gateway does: a call or soft navigation that names an id that isn't registered gets a `404`, see [Request routing](request-routing.md). While a fragment of the gateway uses the deprecated `routePatterns`, such a request still goes by its path, because that's how pages showed a fragment twice.
- **WebSockets in the directory work on Cloudflare Workers only.** [#504](https://github.com/web-fragments/web-fragments/pull/504) adds them on Node.js.
- **Unique ids aren't a security boundary.** Nothing proves that the owner of a domain registered the id.

## Code map

In `packages/web-fragments/src/`:

| File                          | What to find there                                                                                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fragment-directory.ts`       | The urls: `WF_DIRECTORY`, `RESERVED_WF_DIRECTORY`, `isInFragmentDirectory()`, `fragmentIdOfDirectory()`. The only place that takes such a path apart            |
| `gateway/fragment-gateway.ts` | The checks: `checkFragmentId()`, `warnAboutPatternInWfDirectory()`, and the one for duplicates in `registerFragment()`. The routing: `matchRequestToFragment()` |
| `gateway/middleware/web.ts`   | `unknownFragmentResponse()`, the `404`, and the request type `fragment-page` for pages that aren't pierced                                                      |
| `gateway/middleware/node.ts`  | `matchNodeRequestToFragment()` hands unknown ids to the core too, instead of to the next middleware                                                             |

## Changing it

**Tests:** in `packages/web-fragments`, run `pnpm test:unit`, `pnpm test:gateway` and `pnpm test:playground`.

| Test                                      | Covers                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `test/gateway/fragment-directory.spec.ts` | Every rule here: the routing on Node.js and with `getWebMiddleware()`, the `404`, the syntax, and all warnings |
| `src/gateway/fragment-gateway.spec.ts`    | Everything that's routed by patterns and the header                                                            |
| `test/playground/gateway.utils.ts`        | `throwOnWarnings()`: a playground fragment that gets a warning fails the tests                                 |
| `samples/tests/global-setup.ts`           | `checkFragmentIds()`: the same for the ids in the samples                                                      |

- **A new url of Web Fragments goes under `/__wf/_/`**, and the gateway has to serve it before the check for unknown ids. Add it to [the table](#who-owns-which-url).
- **Fragments in tests are called `test.<name>`.** Use another id only to test the id itself.
- **For 1.0**, turn the warnings above into errors, and change the texts in the docs that say "will be an error in 1.0".

## Design log

Newest first. Add an entry when the design changes.

### 2027-01: Ids need a domain

Added the warning for ids without a domain, and "This will be an error in 1.0." to the one for duplicates. [#531](https://github.com/web-fragments/web-fragments/pull/531) had left the first one out, because our own docs, samples and tests would have logged it. The tests and samples have new ids now, and fail if they get a warning.

Also decided: one id for each fragment, without an alias, and our own files directly in `/__wf/_/`, such as `client-<hash>.js`. Before, they were going to be in `/__wf/`, and then in a directory such as `/__wf/_/client/`.

### 2026-12: Route a directory by its id ([RFC 362](https://github.com/web-fragments/web-fragments/discussions/362), [#531](https://github.com/web-fragments/web-fragments/pull/531))

`/__wf/<id>/` goes to the fragment with that id, without a route pattern, and `registerFragment()` checks ids. Considered on the way, and dropped:

- **The `404` only in 1.0.** Two RFCs disagreed about it. Until then, a wrong id would have kept getting the html of the app shell, which was the problem to solve. So it's a breaking change in 0.9.
- **Ids that start with a letter only.** That was the first draft, but domains can start with a digit.
- **A warning for ids such as `_cart`.** They could take reserved urls, so they're an error right away.
- **An implied route pattern, `/__wf/<id>/:_*`.** With the matching of that time, it also matched `/__wf/<id>` without a slash, which could be a file of Web Fragments, and it ignored the case. A strict and case-sensitive pattern would have fixed both, but comparing text is simpler.
- **`/__wf/<id>/_/…` for requests that can't carry a header.** It would have taken a path from the fragment that it may use itself. They get `/__wf/_/request/<id>/…` instead.
- **Removing the prefix before a request is sent on**, and **a prefix that can be configured**, see above.

### Before: a pattern for each directory

The docs recommended `/_fragment/<name>/` for assets, with a route pattern for it, and ids such as `cart`. Nothing connected the two. A missing pattern often got the html of the app shell, and nothing kept two teams from using the same name.
