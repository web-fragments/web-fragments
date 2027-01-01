# Samples

Sample apps that use Web Fragments, and end-to-end tests for them. Each host app runs the Web Fragments gateway and embeds
fragments that are built and served on their own.

```
samples/
├── pierced-react/            a React host app with its gateway in a Cloudflare Worker
│   └── fragments/
│       ├── react-router/     React Router 8 fragment
│       ├── qwik-v1/          Qwik 1 fragment
│       └── qwik-v2/          Qwik 2 (release candidate) fragment
├── node-servers/             the same kind of host app, on Express and on Connect
├── angular/                  an Angular 22 host app, rendered on the server
│   └── fragments/
│       ├── angular-v21/      Angular 21 fragment
│       └── angular-v20/      Angular 20 fragment
├── live-chat/                a host app and a fragment with WebSockets, on Cloudflare Workers and on Express
│   └── fragments/
│       └── chat/             chat fragment, a Cloudflare Worker with a Durable Object
├── netlify/                  a static app shell with its gateway in a Netlify Edge Function
└── tests/                    Playwright tests for every host
```

| Sample                            | What it shows                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [pierced-react](./pierced-react/) | A React single-page app whose gateway runs in a Cloudflare Worker and pierces fragments into the page        |
| [node-servers](./node-servers/)   | A multi-page host app whose gateway runs as Node.js middleware, in Express and in Connect                    |
| [angular](./angular/)             | An Angular host app with two fragments that run older Angular versions, and its gateway in an Express server |
| [live-chat](./live-chat/)         | A chat fragment whose WebSockets reach its own server, in a Cloudflare Worker and in an Express server       |
| [netlify](./netlify/)             | A static app shell whose gateway runs in a Netlify Edge Function                                             |
| [tests](./tests/)                 | End-to-end tests of every host, with its fragments, in Chromium, Firefox and WebKit                          |

The node-servers hosts embed the React Router and Qwik 1 fragments of pierced-react, and the Netlify host embeds the React
Router one. The home pages of pierced-react and node-servers also embed a small fragment deployed on another origin
(https://party-button.fragments.demos.web-fragments.dev), so they need internet access. Set `PARTY_BUTTON_ENDPOINT` to
serve it from elsewhere: the tests point it to a local stand-in.

## Running a sample

From the repository root, after `pnpm install`:

```sh
pnpm --filter pierced-react dev         # http://127.0.0.1:5173
pnpm --filter node-servers dev          # Express on http://127.0.0.1:3005
pnpm --filter node-servers dev:connect  # Connect on http://127.0.0.1:3006
pnpm --filter angular dev               # http://127.0.0.1:4200
pnpm --filter live-chat dev:worker      # http://127.0.0.1:8787, once it's built
```

Each command also builds and starts the fragments that the host embeds, on free ports. The Netlify host needs its fragment
started separately: see its [README](./netlify/README.md#development). Each sample's README describes how to build it and
how to use a fragment that already runs.

## Running the tests

```sh
pnpm -C samples/tests exec playwright install   # once
pnpm -C samples/tests test                      # builds the samples, then tests every host in every browser
```

See the [tests README](./tests/) for how to run one host, browser or test.
