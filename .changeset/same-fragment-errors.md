---
'web-fragments': minor
---

feat(gateway): show the same error for a failed fragment on pierced pages and soft navigations

When a fragment endpoint answers with a 4xx or 5xx status, or can't be reached, the user now sees the same html whether the
fragment is pierced or fetched by `<web-fragment>`: the response of `onEndpointFetchError`, or the gateway's default error message.

- `web-fragments/gateway`: without an `onEndpointFetchError`, a soft navigation now gets the default error message, with the
  endpoint's status. Previously it got the endpoint's own error page, with all of its headers. To keep both, pass the
  response on:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	// ...
  	onEndpointFetchError: (request, responseOrError) => ({
  		response:
  			responseOrError instanceof Response
  				? responseOrError
  				: new Response('<p>The cart is unavailable.</p>', { headers: { 'content-type': 'text/html' } }),
  	}),
  });
  ```

- `web-fragments/gateway`: the default error message keeps the headers of the endpoint's response that are listed in
  `forwardFragmentHeaders`, on pierced pages too. Other headers no longer reach the browser on a failed soft navigation, so
  list the ones you need, for example if the endpoint ends a session with a `Set-Cookie` when it answers with a `401`:

  ```ts
  gateway.registerFragment({
  	fragmentId: 'com.example.cart',
  	// ...
  	forwardFragmentHeaders: ['set-cookie'],
  });
  ```

- `web-fragments/gateway`: the default error message is friendlier to end users in `production` mode, and doesn't reveal
  internals. In `development` mode it now names the fragment too, and shows the headers and body of the endpoint's
  response in collapsed code blocks instead of rendering the body.
- `web-fragments`: `<web-fragment>` shows the html of an error response as is, without `error fetching … (HTTP Status = …)` in
  front of it. It still dispatches an `error` event for it.
