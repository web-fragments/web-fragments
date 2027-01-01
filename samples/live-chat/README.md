# Live chat sample

A shop that embeds a live chat fragment. Both have a WebSocket at `/live`: the shop's sends a countdown, and the chat's
sends the messages. Each reaches its own server:

```ts
// in the shop: the browser requests /live, and the shop's server answers
new WebSocket('/live');

// in the chat: the browser requests /__wf/_/request/chat/live, and the gateway sends it to the chat's server as /live
new WebSocket('/live');
```

`<web-fragment>` adds the fragment's id to the URL, so neither the chat nor its server have to know about the shop.

| Part                                         | What it is                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------- |
| [`index.html`](./index.html), [`src`](./src) | the shop's page                                                             |
| [`worker`](./worker/index.ts)                | the shop on Cloudflare Workers, with a service binding to the chat          |
| [`server`](./server/index.ts)                | the shop on Node.js with Express, using the middleware's `upgrade()` method |
| [`fragments/chat`](./fragments/chat/)        | the chat, a Cloudflare Worker that keeps its WebSockets in a Durable Object |

## Development

From the repository root, after `pnpm install`:

```sh
pnpm --filter live-chat build       # builds the shop's page into dist/
pnpm --filter live-chat dev:worker  # the shop and the chat on Cloudflare Workers
```

For the shop on Node.js, start the chat in one terminal and the shop in another:

```sh
pnpm --filter live-chat___chat-fragment dev  # http://127.0.0.1:8788
pnpm --filter live-chat dev:node             # http://127.0.0.1:3007
```

Set `CHAT_ENDPOINT` to use a chat that runs elsewhere. Open the shop in two windows to chat between them. The chat also
works on its own, without the shop, at its own URL.
