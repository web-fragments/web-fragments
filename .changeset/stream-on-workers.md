---
'web-fragments': patch
---

fix(gateway): stream pierced fragments on Cloudflare Workers

On Cloudflare Workers, `getWebMiddleware()` from `web-fragments/gateway` sends the html of a pierced fragment as it
arrives again. Since April 2025, [a bug in the Workers runtime](https://github.com/cloudflare/workerd/issues/9138) held
the fragment back until all of its html had arrived. For example, a React fragment now shows the fallback right away,
and the reviews once they are ready:

```jsx
<Suspense fallback={<p>Loading reviews…</p>}>
	<Reviews />
</Suspense>
```

The gateway also no longer keeps the whole fragment in memory when a client reads the page slowly.
