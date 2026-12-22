# Tests for the samples

End-to-end [Playwright](https://playwright.dev) tests for the sample apps. They run every host app with its gateway, together with the fragments it embeds, and check that:

- a hard navigation to a fragment's route pierces the fragment into the page
- a soft navigation loads the fragment in the browser (pierced-react and angular, single-page apps)
- a second instance of a fragment loads lazily when it's added to the page ("Toggle host")
- navigating inside a fragment updates the fragment and the URL without reloading the page
- the fragments are interactive
- a fragment and its host can use the same WebSocket URL (live-chat)
- an Angular fragment that's rendered on the server hydrates the pierced DOM instead of rendering it again (angular)
- the home page's party button, a fragment deployed on another origin, throws confetti (pierced-react and node-servers)

| Project                 | Host                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| `pierced-react-dev`     | [pierced-react](../pierced-react) with `vite dev`                        |
| `pierced-react-preview` | [pierced-react](../pierced-react)'s production build with `vite preview` |
| `netlify`               | [Netlify host](../netlify) with Netlify Dev                              |
| `express`               | [node-servers](../node-servers)' Express server                          |
| `connect`               | [node-servers](../node-servers)' Connect server                          |
| `angular-dev`           | [angular](../angular) with `ng serve`                                    |
| `angular`               | [angular](../angular)'s production build with its Express server         |
| `live-chat-worker`      | [live-chat](../live-chat) on Cloudflare Workers with `wrangler dev`      |
| `live-chat-node`        | [live-chat](../live-chat) on Node.js with Express                        |

Each host runs in Chromium, Firefox and WebKit, as projects named `<host>:<browser>`.

## Running the tests

```sh
pnpm exec playwright install   # once
pnpm test                      # builds the samples, then runs every project
```

Once the samples are built, run one project or test with Playwright. Only the Netlify host is rebuilt at startup, because its gateway bundles the fragment's URL.

```sh
pnpm exec playwright test --project='express:chromium'
pnpm exec playwright test -g 'soft navigation'
```

Playwright always starts its own fragments and hosts. Netlify Dev chooses an available port. The other servers listen on port 0, so the operating system gives each a free port. Playwright reads each server's URL from its output: `playwright.config.ts` explains how. The hosts' URLs are printed when the tests start.

The tests don't need internet access. Instead of the party button's deployment, the hosts embed a local stand-in, [`party-button/server.mjs`](./party-button/server.mjs), which Playwright starts and passes to them in `PARTY_BUTTON_ENDPOINT`. Like the real fragment, it adds its click listener on `DOMContentLoaded` from a module script, which it serves with a delay, so the test also checks that a fragment's module scripts run before its `DOMContentLoaded`.
