---
'web-fragments': minor
---

feat(gateway): connect the WebSockets, `EventSource` requests and beacons of a fragment to the fragment's own server

A fragment that calls `new WebSocket('/updates')` works on its own server, but inside a host that path can belong to the host or to another fragment. Now it always reaches the fragment's `endpoint`, without any change in the fragment:

```js
// in the cart fragment
const socket = new WebSocket('/updates'); // reaches the cart's server, which gets /updates
```

`<web-fragment>` adds the fragment's id to the URL that the browser requests, `/__wf/_/request/cart/updates`, and the gateway removes it. The same goes for `EventSource` and `navigator.sendBeacon()`.

With `'path'`, the default, the browser doesn't send cookies that are limited to a path such as `/updates`. If a fragment needs them, put the id into the query instead:

```ts
gateway.registerFragment({
	fragmentId: 'cart',
	// ...
	requestTagging: 'query', // requests /updates?__wf-fragment-id=cart
});
```

On Node.js, the middleware from `web-fragments/gateway/node` has a new `upgrade()` method, which connects the sockets. Apps without it have no WebSockets in fragments, as before:

```ts
const webFragments = getNodeMiddleware(gateway);
app.use(webFragments);

const server = http.createServer(app);
server.on('upgrade', (request, socket, head) => {
	if (webFragments.upgrade(request, socket, head)) return;
	socket.destroy(); // or handle your app's own WebSockets
});
```

On Cloudflare Workers, `getWebMiddleware()` needs no extra code. With a Service Worker gateway, which never sees WebSocket handshakes, a fragment's WebSockets and beacons go to its `endpoint` directly.

If the `endpoint` is a function, return an origin or a `Request`, so that the gateway knows the fragment's server. With a function that returns a `Response`, WebSockets work only on Cloudflare Workers. With a Service Worker gateway, a `Request` must keep the path and query of the request.

**Breaking change:** a fragment's WebSockets, `EventSource` requests and beacons to the page's own origin no longer reach the host, or another fragment whose `routePatterns` match. A fragment shouldn't rely on its host's endpoints, because it then can't run on its own. If a fragment did, let its own server provide the data, or let the host page pass it on:

```diff
  // in the host
+ const channel = new BroadcastChannel('prices');
+ const socket = new WebSocket('/prices');
+ socket.addEventListener('message', ({ data }) => channel.postMessage(data));

  // in the fragment
- new WebSocket('/prices').addEventListener('message', ({ data }) => showPrice(data));
+ new BroadcastChannel('prices').addEventListener('message', ({ data }) => showPrice(data));
```

A fragment's `navigator` is now a proxy of the page's, so that the fragment can have its own `sendBeacon()`. It's no longer the same object, and calling a native function on it, such as `Navigator.prototype.javaEnabled.call(navigator)`, throws a `TypeError`. Call `navigator.javaEnabled()` instead.

If a proxy or CDN in front of your app sends some paths of fragments straight to their servers, such as `/updates`, it now has to pass `/__wf/_/request/` to the gateway too.

All paths of a fragment's server can now be reached through the gateway, not only its `routePatterns`. See https://web-fragments.dev/documentation/gateway#websockets-eventsource-and-beacons for all details, including what to consider for security.
