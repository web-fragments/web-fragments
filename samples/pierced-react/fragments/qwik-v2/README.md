# Qwik 2 fragment

A [Qwik 2](https://qwik.dev/) fragment (currently a release candidate) for the `pierced-react` sample, served from a
Cloudflare Worker. The host app embeds it on `/qwik-v2-page`.

## Commands

| Command       | What it does                                                                   |
| ------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`    | Runs the fragment on its own with Vite's dev server                            |
| `pnpm build`  | Builds the client into `dist/` and the server into `server/`                   |
| `pnpm serve`  | Serves the build from a local Worker on http://localhost:8124 (`wrangler dev`) |
| `pnpm deploy` | Builds and deploys the Worker                                                  |

The host's `pnpm dev` builds and serves this fragment for you.
If the port of `pnpm serve` is taken, the fragment uses a free port and prints the `QWIK_V2_ENDPOINT` to start a host with.

## How it's built

Qwik doesn't support the Cloudflare Vite plugin, so the fragment uses Qwik Router's Cloudflare Pages adapter for the
build and [wrangler](https://developers.cloudflare.com/workers/wrangler/) to run it as a Worker:
`worker/index.js` re-exports the server build, and `dist/` holds the static assets.

The client build lives under `/_fragment/qwik-v2/assets/`, so the gateway can route the fragment's asset requests to it.
