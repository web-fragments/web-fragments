---
'web-fragments': minor
---

fix(gateway): send POST navigations to the app shell and pierce fragments with a GET

A hard navigation with a request body, such as a `<form method="post">` submitted without JavaScript, to a route of a piercing fragment didn't work reliably: the fragment endpoint took the body, so `getWebMiddleware()` failed with `TypeError: Body is unusable`, and the app shell behind `getNodeMiddleware()` could get an empty body.

Now the gateway (`web-fragments/gateway` and `web-fragments/gateway/node`) sends such a navigation to the app shell with its body, and pierces the fragment with a `GET` of the same URL. The app shell owns the document, so it handles the submission, like a multi-page app or CMS expects. This is how `<iframe>` behaves too: after a form `POST` to a page, the page's server gets the `POST`, and each `<iframe>` in the page loads its document with a `GET`.

```html
<!-- in the app shell's page, where the fragment registered for '/blog/:_*' is pierced -->
<form method="post" action="/blog/hello">…</form>
```

`getNodeMiddleware()` also no longer starts reading the request body before anyone asks for it, so an app shell behind it gets the whole body of these navigations, also when it reads the body late (for example after a session lookup) and also on routes of fragments registered with `piercing: false`.

**Breaking change, in theory:** one obscure setup behaves differently. With `getNodeMiddleware()`, if the app shell answered a `POST` to a pierced route without reading its body, the fragment endpoint used to get the `POST` with its body. Now it gets a `GET`, and the app shell gets the body. We know of no app that depends on this, so we don't expect it to affect anyone. If your fragment handles a form `POST` this way, handle the `POST` in the app shell, or submit the form with `fetch()` from the fragment, which still sends the `POST` and its body to the fragment endpoint:

```js
// before: <form method="post" action="/shop/cart"> submitted as a navigation
// after: the same form, submitted from the fragment's JavaScript
form.addEventListener('submit', async (event) => {
	event.preventDefault();
	await fetch(form.action, { method: 'POST', body: new FormData(form) });
});
```

Redirects from the app shell (POST-redirect-GET) pass through to the browser as before. Requests that a fragment makes with `fetch()` or `XMLHttpRequest` still go to the fragment endpoint with their body, so fragments should submit their own forms with `fetch()`.

Fragment forms that are submitted before the fragment's JavaScript has loaded go to the app shell too. If your app needs them to reach the fragment, please tell us about your use case in [#368](https://github.com/web-fragments/web-fragments/issues/368): a POST-redirect-GET to the fragment is one way we could support them.
