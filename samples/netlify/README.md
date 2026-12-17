# Netlify Edge Function sample

The [gateway](./gateway.ts) pierces the [React Router fragment](../pierced-react/fragments/react-router/) into
[a static app shell](./index.html). [Netlify](./netlify.toml) rewrites navigations under `/rr-page` to that shell.
The gateway also handles the fragment's scripts and styles under `/_fragment/react-router/`.

## Development

Run `pnpm install` from the repository root to install the Netlify CLI and workspace dependencies.
In one terminal, start the fragment:

```sh
pnpm --filter pierced-react___react-router-fragment buildAndServe
```

In a second terminal, pass the URL printed by the fragment to the gateway build. For example:

```sh
REACT_ROUTER_ENDPOINT=http://localhost:53114 pnpm --filter netlify-host build
pnpm --filter netlify-host dev
```

Open the URL printed by Netlify Dev and try the counter. View the page source to see the fragment's HTML inside
`<web-fragment-host>` before JavaScript runs.

Rebuild after editing the sample. [Vite's library build](./vite.edge.config.ts) bundles the gateway with the
HTML rewriter's WebAssembly for Deno. Importing the package directly in Netlify's bundler selects the Node.js
implementation, which reads the WebAssembly from disk.

Run `pnpm -C samples/tests test` to build and test all samples, including the
[Netlify tests](../tests/netlify.spec.ts) in Chromium, Firefox and WebKit.

For deployment, set `REACT_ROUTER_ENDPOINT` to the deployed fragment's URL in the Netlify build environment. Set the Netlify
package directory to `samples/netlify` and keep the repository root as the base directory.
