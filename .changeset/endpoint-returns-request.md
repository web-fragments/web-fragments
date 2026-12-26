---
'web-fragments': minor
---

feat(gateway): let `endpoint` functions return an origin or a `Request`

An `endpoint` function can now decide where a request goes and leave the sending to the gateway. It can return a string, which is the origin to send the request to, or a `Request` to send. Functions that return a `Response` work as before.

```ts
// before: call fetch(), and deal with redirects and compressed responses yourself
endpoint: (request, init) => {
	const { pathname, search } = new URL(request.url);
	return fetch(new Request(new URL(pathname + search, lookUpAppOrigin(request)), request), init);
},

// after: return the origin, and the gateway adds the path and query
endpoint: (request) => lookUpAppOrigin(request),
```

Return a `Request` to change the path:

```ts
endpoint: (request) => {
	const { pathname, search } = new URL(request.url);
	return new Request(new URL(`/apps/cart${pathname}${search}`, 'https://shop.example.com'), request);
},
```

With a string or a `Request`, the server you pick gets the visitor's headers, including cookies, and your `additionalHeaders`, as with a string `endpoint`. To hold a header back, delete it from the received request:

```ts
endpoint: (request) => {
	request.headers.delete('cookie');
	return 'https://widgets.example.com';
},
```

A function that returns anything else, a string that isn't an `http:` or `https:` origin, or a `Request` with `redirect: 'error'`, now fails with an error that says what is expected. It reaches `onSsrFetchError` like any other failed request. See [Endpoint functions](https://web-fragments.dev/documentation/gateway/#endpoint-functions).
