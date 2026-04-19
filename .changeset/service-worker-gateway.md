---
'web-fragments': minor
---

feat(gateway): run the fragment gateway in a Service Worker

`getWebMiddleware()` from `web-fragments/gateway` now also works in a Service Worker, so an application whose hosting can't run server-side middleware, such as a static host, can pierce fragments into its pages. Server-side middleware remains the recommended production setup. Call the middleware from the Service Worker's `fetch` event handler:

```js
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

const middleware = getWebMiddleware(gateway);
self.addEventListener('fetch', (event) =>
	event.respondWith(middleware(event.request, (shellRequest = event.request) => fetch(shellRequest))),
);
```

The gateway docs explain when to choose it and how it differs from a server-side gateway: the first visit isn't pierced, search engines don't see fragments, and a cross-origin fragment endpoint must allow CORS requests. See https://web-fragments.dev/documentation/gateway#running-the-gateway-in-a-service-worker
