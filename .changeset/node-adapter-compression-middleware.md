---
'web-fragments': patch
---

fix(gateway): keep `getNodeMiddleware()` working next to compression middleware

Compression middleware for Node.js servers (`compression`, `@polka/compression`, which Vite's preview server uses) patches the response it is given, and keeps the response's event listeners to itself until the first write. Next to `getNodeMiddleware()` from `web-fragments/gateway/node` that broke two things:

- Mounted behind the gateway, it took over the listeners of the response the gateway sends, so the connection was closed before the response was complete.
- Mounted in front of the gateway, it held back the `drain` events an app shell waits for, so a large app shell response that the gateway had to read before writing anything, such as one it pierces a fragment into, could stall for good.

Both orders work now:

```js
app.use(compression());
app.use(getNodeMiddleware(gateway));
```
