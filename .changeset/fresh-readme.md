---
'web-fragments': patch
---

docs: rewrite the README, and add an npm description and keywords

The README on npm now has a quick start, explains how Web Fragments works and what it does and doesn't isolate, compares it with iframes and Module Federation, and lists the supported environments and known limitations. It also shows how one registration can serve any number of apps, including ones generated after the gateway was deployed:

```js
gateway.registerFragment({
	fragmentId: 'com.example.generated-apps',
	piercing: false,
	routes: { navigations: ['/_generated/:appId/:_*'], assets: ['/_generated/:appId/:_*'] },
	endpoint: async (request) => {
		const appId = new URL(request.url).pathname.split('/')[2];
		return new Response(await loadGeneratedApp(appId), { headers: { 'content-type': 'text/html' } });
	},
});
```
