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
└── tests/                    Playwright tests for every host
```

| Sample                            | What it shows                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [pierced-react](./pierced-react/) | A React single-page app whose gateway runs in a Cloudflare Worker and pierces fragments into the page |
| [node-servers](./node-servers/)   | A multi-page host app whose gateway runs as Node.js middleware, in Express and in Connect             |
| [tests](./tests/)                 | End-to-end tests of every host, with its fragments, in Chromium, Firefox and WebKit                   |

The node-servers hosts embed the React Router and Qwik 1 fragments of pierced-react. Every host's home page also embeds a
small fragment deployed on another origin (https://party-button.fragments.demos.web-fragments.dev), so it needs internet
access.

## Running a sample

From the repository root, after `pnpm install`:

```sh
pnpm --filter pierced-react dev         # http://localhost:5173
pnpm --filter node-servers dev          # Express on http://localhost:3005
pnpm --filter node-servers dev:connect  # Connect on http://localhost:3006
```

Each command also builds and starts the fragments that the host embeds:

| Fragment                                                | Port |
| ------------------------------------------------------- | ---- |
| [React Router](./pierced-react/fragments/react-router/) | 3000 |
| [Qwik 1](./pierced-react/fragments/qwik-v1/)            | 8123 |
| [Qwik 2](./pierced-react/fragments/qwik-v2/)            | 8124 |

Run one host at a time, since they start the fragments on the same ports. See each sample's README for how to build,
preview and deploy it.

## Running the tests

```sh
pnpm -C samples/tests exec playwright install   # once
pnpm -C samples/tests test                      # builds the samples, then tests every host in every browser
```

See the [tests README](./tests/) for how to run one host, browser or test.
