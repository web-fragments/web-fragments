# Tests for the samples

End-to-end [Playwright](https://playwright.dev) tests for the sample apps. They run every host app with its gateway, together with the fragments it embeds, and check that:

- a hard navigation to a fragment's route pierces the fragment into the page
- a soft navigation loads the fragment in the browser (pierced-react and angular, single-page apps)
- a second instance of a fragment loads lazily when it's added to the page ("Toggle host")
- navigating inside a fragment updates the fragment and the URL without reloading the page
- the fragments are interactive
- an Angular fragment that's rendered on the server hydrates the pierced DOM instead of rendering it again (angular)

| Project                 | Host                                                                             |
| ----------------------- | -------------------------------------------------------------------------------- |
| `pierced-react-dev`     | [pierced-react](../pierced-react) with `vite dev` on http://localhost:5173       |
| `pierced-react-preview` | [pierced-react](../pierced-react)'s production build with `vite preview` (:4173) |
| `express`               | [node-servers](../node-servers)' Express server on http://localhost:3005         |
| `connect`               | [node-servers](../node-servers)' Connect server on http://localhost:3006         |
| `angular-dev`           | [angular](../angular) with `ng serve` on http://localhost:4200                   |
| `angular`               | [angular](../angular)'s production build with its Express server (:4000)         |

Each host runs in Chromium, Firefox and WebKit, as projects named `<host>:<browser>`.

## Running the tests

```sh
pnpm exec playwright install   # once
pnpm test                      # builds the samples, then runs every project
```

Once the samples are built, run one project or test without building them again:

```sh
pnpm exec playwright test --project='express:chromium'
pnpm exec playwright test -g 'soft navigation'
```

Playwright starts the fragments and the hosts. A host or fragment that's already running on its port is reused, except on CI.
