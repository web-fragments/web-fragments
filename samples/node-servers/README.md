# Node.js server samples

The same host app served by two Node.js servers, [Express](./app/server/src/express.ts) and
[Connect](./app/server/src/connect.ts). Each runs the Web Fragments gateway with the
[Node.js middleware](https://web-fragments.dev/documentation/gateway/) (`web-fragments/gateway/node`) and embeds the
React Router and Qwik fragments of the [pierced-react sample](../pierced-react/).

| Page            | Fragment                                                            |
| --------------- | ------------------------------------------------------------------- |
| `/rr-page`      | [React Router](../pierced-react/fragments/react-router/), port 3000 |
| `/qwik-v1-page` | [Qwik](../pierced-react/fragments/qwik-v1/), port 8123              |

The home page also embeds a small fragment deployed on another origin, with `<web-fragment src>`.

## Development

From the repository root, after `pnpm install`:

```sh
pnpm --filter node-servers build        # builds the client pages into dist/
pnpm --filter node-servers dev          # Express on http://localhost:3005
pnpm --filter node-servers dev:connect  # Connect on http://localhost:3006
```

`dev` and `dev:connect` run [`scripts/dev-with-fragments.mjs`](./scripts/dev-with-fragments.mjs), which builds and
serves both fragments, then starts the server with [tsx](https://tsx.is). Ctrl+C stops everything.

A server whose port is taken uses a free one instead, so look for the URLs in the output. If you run a fragment
yourself, set `REACT_ROUTER_ENDPOINT` or `QWIK_V1_ENDPOINT` to its URL and the script won't start it.

The client pages live in [`app/client`](./app/client/) and are built with Vite.
