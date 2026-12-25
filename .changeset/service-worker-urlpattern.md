---
'web-fragments': patch
---

fix(gateway): explain how to get URLPattern in a Service Worker

The gateway matches route patterns with `URLPattern`. In a Service Worker gateway running in a browser without it (Firefox before 142, Safari before 26), the gateway tried to load the polyfill, which Service Workers can't import, and its error talked about Node.js. It now says what to do instead: import the polyfill at the top of the Service Worker, before the gateway.

```js
// sw.js
import 'urlpattern-polyfill';
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';
```
