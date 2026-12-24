# Live chat sample

A shop that embeds a live chat fragment. Both have a WebSocket at `/live`: the shop's sends a countdown, and the chat's
sends the messages. Each reaches its own server, because the gateway config of the chat sets `urlTagging`:

```ts
gateway.registerFragment({
	fragmentId: 'chat',
	// ...
	urlTagging: 'path', // the browser requests /__wf/_/ws/chat/live, and the chat's server gets /live
});
```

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
pnpm --filter live-chat___chat-fragment dev  # http://localhost:8788
pnpm --filter live-chat dev:node             # http://localhost:3007
```

Set `CHAT_ENDPOINT` to use a chat that runs elsewhere. Open the shop in two windows to chat between them. The chat also
works on its own, without the shop, at its own URL.
