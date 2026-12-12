# Pierced React sample

A React host app that embeds fragments built with other frameworks. A Cloudflare Worker runs the Web Fragments gateway
([`worker/index.ts`](./worker/index.ts)) with the [Web Fetch API middleware](https://web-fragments.dev/documentation/gateway/):
it pierces each fragment's server-rendered HTML into the host's response, and the `<web-fragment>` element takes over in
the browser.

| Page            | Fragment                                              | Built with                 |
| --------------- | ----------------------------------------------------- | -------------------------- |
| `/rr-page`      | [`fragments/react-router`](./fragments/react-router/) | React Router 8             |
| `/qwik-v1-page` | [`fragments/qwik-v1`](./fragments/qwik-v1/)           | Qwik 1                     |
| `/qwik-v2-page` | [`fragments/qwik-v2`](./fragments/qwik-v2/)           | Qwik 2 (release candidate) |

The home page also embeds a small fragment deployed on another origin, with `<web-fragment src>`.

## Development

From the repository root, after `pnpm install`:

```sh
pnpm --filter pierced-react dev
```

This starts the host with Vite and the [Cloudflare Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/),
so the Worker and its gateway run in the Workers runtime, on http://localhost:5173. It also builds and serves the
fragments: React Router on port 3000, Qwik on 8123 and Qwik 2 on 8124. The first start takes a minute while the
fragments build.

A server whose port is taken uses a free one instead, so look for the URLs in the output. To run a fragment yourself,
start it first and tell the host where it runs:

```sh
pnpm --filter pierced-react___qwik-v1-fragment buildAndServe  # prints its URL
QWIK_V1_ENDPOINT=http://localhost:8123 pnpm --filter pierced-react dev
```

The other fragments' variables are `REACT_ROUTER_ENDPOINT` and `QWIK_V2_ENDPOINT`. The host starts the fragments whose
variable isn't set.

## Build and deploy

```sh
pnpm --filter pierced-react build    # type-checks and builds the Worker and the app into .cloudflare/output
pnpm --filter pierced-react preview  # serves the production build locally
pnpm --filter pierced-react run deploy --secrets-file endpoints.env  # deploys with `cf deploy`
```

[`cloudflare.config.ts`](./cloudflare.config.ts) configures the Worker. Its static assets are the React app, and
`runWorkerFirst` sends every request to the Worker first, so the gateway can pierce fragments into page navigations.
Each fragment deploys on its own: see its README. To deploy the host, put the deployed fragments' URLs in a file and pass
it with `--secrets-file`:

```sh
# endpoints.env
REACT_ROUTER_ENDPOINT=https://...
QWIK_V1_ENDPOINT=https://...
QWIK_V2_ENDPOINT=https://...
```
