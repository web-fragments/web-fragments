---
'web-fragments': minor
---

feat(gateway): connect the WebSockets, `EventSource` requests and beacons of a fragment to the fragment's own server

A fragment that calls `new WebSocket('/updates')` works on its own server, but inside a host that path can belong to the host or to another fragment. With the new `urlTagging` option of `registerFragment()`, it always reaches the fragment's `endpoint`:

```ts
gateway.registerFragment({
	fragmentId: 'cart',
	// ...
	urlTagging: 'path',
});
```

`<web-fragment>` adds the fragment's id to the URL that the browser requests, and the gateway removes it. `'path'` requests `/__wf/_/ws/cart/updates`, and `'query'` requests `/updates?__wf-fragment-id=cart`. The option also covers `EventSource` and `navigator.sendBeacon()`. Without it, nothing changes for these requests.

On Node.js, the middleware from `web-fragments/gateway/node` has a new `upgrade()` method, which connects the sockets:

```ts
const webFragments = getNodeMiddleware(gateway);
app.use(webFragments);

const server = http.createServer(app);
server.on('upgrade', (request, socket, head) => {
	if (webFragments.upgrade(request, socket, head)) return;
	socket.destroy(); // or handle your app's own WebSockets
});
```

On Cloudflare Workers, `getWebMiddleware()` needs no extra code. With a Service Worker gateway, which never sees WebSocket handshakes, a fragment's WebSockets connect to its `endpoint` directly.

A WebSocket handshake under `/__wf/<fragmentId>/` now reaches the fragment with that id, whatever its `routePatterns`. One that names no registered fragment gets a `404`.

See https://web-fragments.dev/documentation/gateway#websockets-eventsource-and-beacons for all details, including what to consider for security.
