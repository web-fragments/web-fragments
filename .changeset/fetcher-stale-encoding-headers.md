---
'web-fragments': patch
---

fix(gateway): drop stale encoding headers from a gzip or deflate response a fetcher endpoint already decoded

A fetcher (function) `endpoint` that wraps `fetch()` gets back a body that `fetch()` already decoded, but with the `Content-Encoding` and `Content-Length` headers of the compressed payload. Outside of workerd, which re-encodes outgoing bodies, the gateway forwarded those headers with assets and data responses, so clients failed to decode them or truncated them (pierced html and soft navigation html were already handled). For example, on Node.js this fetcher served broken scripts:

```js
gateway.registerFragment({
	fragmentId: 'remote',
	routePatterns: ['/_fragment/remote/:_*'],
	endpoint: (request, init) => {
		const { pathname, search } = new URL(request.url);
		return fetch(new URL(pathname + search, 'https://remote.example.com'), { ...init, headers: request.headers });
	},
});
```

The gateway now drops those headers from a fetcher's `gzip` or `deflate` response whose body doesn't start with the signature of its coding, and weakens a strong `ETag`. A body that is still encoded, e.g. from an app with compression middleware, keeps its headers. So do responses without a body (`HEAD`, `304`), `206 Partial Content` responses, and responses in `br` or another coding, since nothing tells whether those are still encoded.

The `Accept-Encoding` the gateway sends to a fetcher is unchanged. A `br` response from a fetcher that wraps `fetch()` is not covered yet: until it is, such a fetcher can drop `content-encoding` and `content-length` itself. See [Compressed responses from an `endpoint` function](https://web-fragments.dev/documentation/gateway/#compressed-responses-from-an-endpoint-function).
