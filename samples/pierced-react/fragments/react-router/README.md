# React Router fragment

A counter app built with [React Router 8](https://reactrouter.com) that the pierced-react host and the Node.js samples embed as a web fragment.

- a counter with increment, decrement and copy-to-clipboard buttons
- client-side navigation between `/rr-page` and `/rr-page/details`
- streaming loader data on the details page
- works pierced into the host's HTML by the gateway, and fetched in the browser

The fragment runs as a Cloudflare Worker through the [Cloudflare Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/); `cloudflare.config.ts` configures the Worker.

## Development

The host samples start this fragment for you. To run it on its own:

```sh
pnpm dev            # dev server with HMR on http://localhost:3000
pnpm buildAndServe  # production build served on http://localhost:3000
```

If port 3000 is taken, the fragment uses a free port and prints the `REACT_ROUTER_ENDPOINT` to start a host with.

## Deployment

```sh
pnpm deploy         # builds and deploys the Worker with `cf deploy`
```

## Notes for fragments

- The root layout always renders a whole document (`<html>`, `<head>`, `<body>`). When the gateway embeds the fragment, it turns those into `<wf-html>`, `<wf-head>` and `<wf-body>`, and React hydrates them as the document's html, head and body.
- The client and server assets are served under `/_fragment/react-router/`, a path the gateways route to this fragment.
- `routeDiscovery: { mode: 'initial' }` in `react-router.config.ts` turns off lazy route discovery, whose `/__manifest` requests would go to the host's origin.
