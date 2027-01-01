# Request tagging

How a fragment's requests reach the fragment's own server when they can't carry a header: `WebSocket`, `EventSource` and `navigator.sendBeacon()`. Read this before you change how these requests are named, routed or connected.

- **Users read:** [WebSockets, `EventSource` and beacons](https://web-fragments.dev/documentation/gateway/#websockets-eventsource-and-beacons) in the docs
- **Discussed in:** [RFC 406](https://github.com/web-fragments/web-fragments/discussions/406), and [RFC 362](https://github.com/web-fragments/web-fragments/discussions/362) for the `/__wf/` urls
- **Code:** see the [code map](#code-map)

## Summary

A fragment uses the same urls as on its own server, such as `new WebSocket('/updates')`. Inside a host, that path alone doesn't say who made the request. `fetch()` and `XMLHttpRequest` say it in the `X-Web-Fragment-Id` header, but the browser lets no script add a header to the other three. So reframed puts the fragment's id into the url, the gateway takes it out and routes by it, and **neither the fragment's code nor its server notice.**

| `requestTagging`   | The browser requests             | The fragment's server gets |
| ------------------ | -------------------------------- | -------------------------- |
| `'path'` (default) | `/__wf/_/request/cart/updates`   | `/updates`                 |
| `'query'`          | `/updates?__wf-fragment-id=cart` | `/updates`                 |

## Rules

1. **The id decides, never the path.** A tagged request goes to the named fragment or gets a `404`. It never falls through to `routePatterns` or to the app shell, which would hide the mistake, or send it to someone else's server.
2. **The fragment doesn't see the tag**, on either side: not in `socket.url`, in errors, in the request that its server gets, or in redirects.
3. **The tag is a routing hint, not a security boundary.** Anyone can send a tagged request. All paths of a fragment's server count as public.
4. **A tagged url is never a page.** Otherwise a link or an iframe could open any path of the fragment's server as a page of the host's origin.
5. **Only requests to the page's own origin are tagged**, and not those under `/__wf/`, which already name their fragment.
6. **The host's objects stay untouched.** The fragment shares the page's `navigator`, so `sendBeacon()` must not be patched there.
7. **The gateway tells the browser the mode** (the `request-tagging` attribute, or the `x-web-fragment-request-tagging` header). Without it, reframed doesn't tag: a cached newer `<web-fragment>` may run with an older gateway.

## How it works

```mermaid
flowchart LR
  code["<b>Fragment's code</b><br>new WebSocket('/updates')"]
  reframed["<b>reframed</b><br>adds the id"]
  gateway["<b>Gateway</b><br>routes by the id,<br>and removes it"]
  server["<b>Fragment's server</b><br>/updates"]
  code --> reframed
  reframed -- "/__wf/_/request/cart/updates" --> gateway
  gateway -- "/updates" --> server
```

### In the browser

`patchTaggedRequests()` replaces `WebSocket` and `EventSource` in the fragment realm with a `Proxy` of the native constructor. That keeps its name, constants and errors, and subclasses work.

`navigator` is harder, because fragments get the host's. Each fragment gets a `Proxy` of it with its own `sendBeacon()`. The cost: the fragment's `navigator` is no longer the same object as the host's, and native functions called on the proxy, such as `Navigator.prototype.javaEnabled.call(navigator)`, throw.

### In the gateway

| Runtime            | How a WebSocket is connected                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers | It's part of the `Response` of `fetch()`, so the web middleware passes it on. Copying a response in the wrong way loses it.                          |
| Node.js            | Handshakes never reach middleware, and `fetch()` can't do them. The app calls `upgrade()` from the server's `'upgrade'` event, which opens a tunnel. |
| Service Worker     | Handshakes never reach it. The browser connects to the fragment's server directly, see below.                                                        |

- **`upgrade()` only takes handshakes with an id in the url**, and returns `false` for all others. Otherwise a fragment's `routePatterns` could take over the host's own sockets.
- **An endpoint function that returns a `Response` can't connect a WebSocket on Node.js**, so it has to return an origin or a `Request`.
- **Redirects get the tag again.** Browsers follow those of an `EventSource`, and WebKit follows those of a handshake. Without the tag, they would leave the fragment.

### With a Service Worker gateway

WebSockets go to the fragment's server directly. So do beacons, because Firefox doesn't show a Service Worker the ones that are sent while the user leaves the page. The gateway tells the browser the server's origin in `direct-endpoint`. It can't know it if an endpoint function answers requests itself or changes their path. Then the tagged url goes to the host, which can forward it.

## Alternatives

- **Off by default, or an option to turn it off.** Then a path means the host's server in one fragment and the fragment's server in another, and a fragment that relies on its host's socket can't run on its own.
- **One url for sockets and another for the rest** (`/__wf/_/ws/` and `/__wf/_/http/`). The `Upgrade` header already tells them apart.
- **`/__wf/<id>/…` with a reserved name inside.** That directory belongs to the fragment, and its server gets the path unchanged, so a reserved name could collide with its files.
- **`'query'` as the default.** It keeps cookies that are limited to a path, which `'path'` doesn't. But then sockets can be at any path, and a proxy or CDN needs a rule for each.
- **A cookie for the id.** All fragments of a page share its cookies, so it can't say which one made a request.
- **Patching the host's `navigator.sendBeacon()`.** It would also change the host's beacons and those of other fragments.

## Code map

In `packages/web-fragments/src`:

| File                                   | Does                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `request-tag.ts`                       | Adds the tag to a url and parses it. Shared by the browser and the gateway |
| `elements/reframed/tagged-requests.ts` | Patches `WebSocket`, `EventSource` and `navigator` of the fragment realm   |
| `gateway/tagged-requests.ts`           | Routes tagged requests and handshakes, tags redirects                      |
| `gateway/middleware/web.ts`            | Uses the route, and answers unknown ids                                    |
| `gateway/middleware/node-upgrade.ts`   | `upgrade()`: the tunnel between the browser and the fragment's server      |

## How to test a change

| Test                                             | Covers                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `test/gateway/request-tagging.spec.ts`           | Node.js, web and Service Worker gateways with real servers, and broken clients |
| `test/gateway/workerd-websockets.spec.ts`        | WebSockets on workerd, with a Durable Object                                   |
| `test/playground/request-tagging-path`           | Both modes in real browsers. The host and the fragments share all their urls   |
| `test/playground/service-worker-request-tagging` | Direct connections with a Service Worker gateway                               |
| `samples/live-chat`                              | A small app on Cloudflare Workers and on Express                               |

Test all three browsers. They differ most in redirects, and in beacons sent while the page goes away.

## Open questions

- Web Workers have their own globals, which aren't patched ([#447](https://github.com/web-fragments/web-fragments/issues/447)).

## Design log

### 2027-01: First version ([RFC 406](https://github.com/web-fragments/web-fragments/discussions/406), [#504](https://github.com/web-fragments/web-fragments/pull/504))

It started as `urlTagging`, off by default, with separate urls for sockets and for HTTP requests. Reviews made it `requestTagging`, always on, with one url. The reasons are under [Alternatives](#alternatives).
