---
'web-fragments': patch
---

`web-fragments/gateway/node`: an app that sends its response with `stream.pipeline()` behind `getNodeMiddleware()` no longer makes Node.js print a false `MaxListenersExceededWarning`:

```js
app.use(getNodeMiddleware(gateway));
app.get('/', (req, res) => stream.pipeline(body, res, () => {}));
```
