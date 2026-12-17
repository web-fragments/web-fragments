# Angular sample

An Angular host app that embeds two other Angular apps as fragments, each built, versioned and served on its own. The
host runs the latest Angular, and the fragments run older versions, as they would in a large organization that upgrades
its apps one at a time.

| Page                | Fragment                                            | Angular | Rendering                         | Change detection |
| ------------------- | --------------------------------------------------- | ------- | --------------------------------- | ---------------- |
| `/` and every page  | the host app (this directory)                       | 22      | on the server, hydrated           | zoneless         |
| `/angular-v21-page` | [`fragments/angular-v21`](./fragments/angular-v21/) | 21      | on the server, hydrated           | Zone.js          |
| `/angular-v20-page` | [`fragments/angular-v20`](./fragments/angular-v20/) | 20      | in the browser (client-side only) | Zone.js          |

Angular 22 is the active release, and Angular 21 is in long-term support until 2027-06. Angular 20 is out of support
since 2026-11, but many apps still run it. See [Angular's release schedule](https://angular.dev/reference/releases).

The host's Express server ([`src/server.ts`](./src/server.ts)) runs the Web Fragments gateway with the
[Node.js middleware](https://web-fragments.dev/documentation/gateway/) before Angular's server-side rendering. On a hard
navigation to a fragment's page, the gateway fetches the fragment's HTML and pierces it into the page that Angular
rendered; on a navigation inside the host app, the `<web-fragment>` element fetches the fragment in the browser.

## Development

From the repository root, after `pnpm install`:

```sh
pnpm --filter angular dev   # the host with `ng serve` on http://localhost:4200
```

Or build and serve the host's production build on http://localhost:4000:

```sh
pnpm --filter angular build
pnpm --filter angular start
```

`dev` and `start` run [`scripts/with-fragments.mjs`](./scripts/with-fragments.mjs), which first builds and serves the
fragments. They run on free ports, and the script passes their URLs to the host in `ANGULAR_V21_ENDPOINT` and
`ANGULAR_V20_ENDPOINT`. Set one of these yourself to use a fragment that already runs. Ctrl+C stops everything.

## How the host embeds the fragments

The gateway routes each fragment's pages and its scripts and styles to the fragment's server:

```ts
gateway.registerFragment({
	fragmentId: 'angular-v21',
	routePatterns: ['/angular-v21-page/:_*', '/__wf/dev.web-fragments.samples.angular-v21/:_*'],
	endpoint: process.env['ANGULAR_V21_ENDPOINT']!,
});
```

The sample registers each fragment a second time under another id, with `piercing: false`, to compare a fragment that is
pierced into the page with one that the browser fetches. The pierced one is registered first: the request for a page
doesn't name a fragment, so the gateway takes the first one that matches.

[`src/main.ts`](./src/main.ts) calls `initializeWebFragments()` before Angular bootstraps, so that the fragments that the
gateway pierced into the page are claimed by their `<web-fragment>` elements before Angular hydrates it. The page
component ([`src/app/pages/fragment-page.ts`](./src/app/pages/fragment-page.ts)) uses `<web-fragment>` with
`CUSTOM_ELEMENTS_SCHEMA`.

## Things to know when you use Angular with Web Fragments

- **Serve each fragment's assets under its own path.** Angular apps load their scripts relative to `<base href="/">`,
  which can't work for a fragment that shares the host's origin (see
  [#241](https://github.com/web-fragments/web-fragments/issues/241)). Set `deployUrl` in the fragment's `angular.json`
  to a path that the gateway routes to the fragment, such as `/__wf/dev.web-fragments.samples.angular-v21/`, and serve the
  build output at that path.
- **Allow the gateway's host name in the fragment's server.** Angular's server-side rendering accepts only the host names
  in `security.allowedHosts` of `angular.json`, and otherwise falls back to rendering in the browser. The fragments here
  allow `localhost`, the host name of their endpoints in the gateway.
- **Keep the `fragment-id` attribute static.** `<web-fragment>` reads `fragment-id` when it's inserted into the document,
  but Angular sets bound attributes such as `[attr.fragment-id]` after it inserts the element, so `<web-fragment>` throws
  "missing fragment-id attribute". Write `fragment-id="…"` in the template instead.
  ([#395](https://github.com/web-fragments/web-fragments/issues/395))
- **Don't bundle the gateway's HTML rewriter into an Angular server.** The gateway uses
  [`htmlrewriter`](https://www.npmjs.com/package/wf-htmlrewriter) on Node.js, which loads a WebAssembly file at runtime,
  and the Angular CLI's server bundle can't include it
  ([#280](https://github.com/web-fragments/web-fragments/issues/280)). The host lists `htmlrewriter` in
  `externalDependencies` of `angular.json`, and as a dependency in `package.json`, so Node.js loads it from
  `node_modules`.
- **Expect errors in the console with incremental hydration.** When a fragment uses `withIncrementalHydration()`, each
  click in it makes the host's Angular log "Cannot redefine property: stopPropagation"
  ([#400](https://github.com/web-fragments/web-fragments/issues/400)). The fragment still works.

In this repository, `web-fragments` resolves to the package's TypeScript sources, which the Angular CLI can't compile with
an app's settings. [`tsconfig.json`](./tsconfig.json) maps it to the package's build output in `dist`, which is what an
app gets when it installs `web-fragments` from npm. Apps that install it from npm don't need those `paths`.
