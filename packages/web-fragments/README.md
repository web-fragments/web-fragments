<!-- prettier-ignore -->
<div align="center">

<img src="https://raw.githubusercontent.com/web-fragments/web-fragments/main/docs/src/assets/favicons/favicon.svg" alt="Web Fragments logo" height="64" />

# Web Fragments

**A radically new architecture for micro-frontends: independently deployed apps, isolated from each other, that look and feel like one.**

[![npm version](https://img.shields.io/npm/v/web-fragments?style=flat-square)](https://www.npmjs.com/package/web-fragments)
[![Documentation](https://img.shields.io/badge/Docs-web--fragments.dev-fuchsia?style=flat-square)](https://web-fragments.dev/)
[![Discord](https://img.shields.io/badge/Discord-8A2BE2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/dcgA8YxyCb)
[![License](https://img.shields.io/badge/License-MIT-white?style=flat-square)](https://github.com/web-fragments/web-fragments/blob/main/LICENSE)

[Why](#why-web-fragments) | [Quick start](#quick-start) | [How it works](#how-it-works) | [Isolation](#what-is-and-isnt-isolated) | [Comparison](#how-it-compares) | [Compatibility](#compatibility-and-known-limitations) | [Learn more](#learn-more)

</div>

Web Fragments lets you build a web UI out of separate apps, called fragments. Each fragment can use its own framework, build and deployment, and still shares the page, the URL and the browser history with the rest of your UI. It works with the app you already have, whatever it's built with.

> [!NOTE]
> Web Fragments is in beta and inching towards a stable 1.0 release, while already supporting production usage and actively soliciting [feedback](https://discord.gg/dcgA8YxyCb). We're very careful with breaking changes. We document each one, with migration steps, in the [release notes](https://github.com/web-fragments/web-fragments/releases), and where possible we deprecate an API first and plan to remove it only in 1.0, so that upgrading stays smooth.

## Why Web Fragments

- **Modernize incrementally.** Replace a large frontend one route or one widget at a time, starting with the most valuable parts, instead of betting on a rewrite.
- **Let teams ship independently.** Each fragment is developed, tested, deployed and rolled back on its own. Teams don't wait for a shared release, or for everyone to upgrade a shared framework.
- **Consolidate a multitude of apps into a cohesive user experience, safely.** Different frameworks, build tools, hosting solutions and even conflicting dependencies can coexist on a single page without breaking each other.
- **Scale development with AI agents.** Agents work best on small, self-contained codebases with clear boundaries. A fragment is exactly that, so many people and agents can build and ship in parallel, and the isolation limits how far a mistake in one fragment can spread.
- **Build new kinds of user experiences with generated UIs.** Make your product hyper-context-aware and hyper-customized to each user by bringing UIs generated on the fly into it, [without redeploying the product](#add-apps-at-runtime). A fragment is just an app served over HTTP, so it can be generated a moment ago, or on demand for each user, and still appear as part of the page.

## Quick start

This adds a [small demo fragment](https://github.com/web-fragments/party-button-fragment), which is already deployed, to the home page of your app.

**1. Install the package**

```sh
npm install web-fragments
```

**2. Initialize the library** in your app's client-side code, as early as possible:

```js
import { initializeWebFragments } from 'web-fragments';

initializeWebFragments();
```

**3. Place the fragment** in your app's HTML or templates:

```html
<web-fragment fragment-id="dev.web-fragments.demos.fragments.party-button"></web-fragment>
```

**4. Register the fragment** with the gateway, which runs on your server:

```js
// gateway.js
import { FragmentGateway } from 'web-fragments/gateway';

export const gateway = new FragmentGateway();

gateway.registerFragment({
	// also names the directory of the fragment's own assets, /__wf/<fragmentId>/
	fragmentId: 'dev.web-fragments.demos.fragments.party-button',
	// where the fragment is deployed
	endpoint: 'https://party-button.fragments.demos.web-fragments.dev',
	// the page of your app that shows the fragment
	routePatterns: ['/'],
});
```

**5. Add the gateway as middleware** in front of your app. With Express:

```js
import express from 'express';
import { getNodeMiddleware } from 'web-fragments/gateway/node';
import { gateway } from './gateway.js';

const app = express();

app.use(getNodeMiddleware(gateway));
app.use(express.static('public')); // your existing app

app.listen(3000);
```

Or in a Cloudflare Worker that serves your app's static assets:

```js
import { getWebMiddleware } from 'web-fragments/gateway';
import { gateway } from './gateway.js';

const middleware = getWebMiddleware(gateway);

export default {
	fetch(request, env) {
		return middleware(request, (shellRequest = request) => env.ASSETS.fetch(shellRequest));
	},
};
```

Open your app and press the button. 🎉 The [getting started guide](https://web-fragments.dev/documentation/getting-started/) explains each step.

### Add apps at runtime

An `endpoint` can also be a function. One registration can then serve any number of apps, including ones that didn't exist when you deployed the gateway:

```js
gateway.registerFragment({
	fragmentId: 'generated-apps',
	piercing: false,
	routePatterns: ['/_generated/:appId/:_*'],
	endpoint: async (request) => {
		const appId = new URL(request.url).pathname.split('/')[2];
		const html = await loadGeneratedApp(appId); // from your storage

		return new Response(html, { headers: { 'content-type': 'text/html' } });
	},
});
```

```html
<web-fragment fragment-id="sales-report" src="/_generated/sales-report/"></web-fragment>
```

Generated code needs the same trust as the rest of your app: see [what is and isn't isolated](#what-is-and-isnt-isolated).

## How it works

1. **The gateway** is a thin middleware in front of your app. It sends each request to your app or to a fragment's endpoint, so everything lives on one origin.
2. **Piercing** puts the fragment's server-rendered HTML into the first response of your app, so users see the fragment before your app's JavaScript has loaded.
3. **`<web-fragment>`** marks where the fragment belongs in the page. It adopts the pierced fragment, or fetches it from the gateway, and keeps its DOM in a shadow root.
4. **Reframing** runs the fragment's JavaScript in its own context, backed by a hidden iframe. Its `document`, `location` and `history` are patched to work on the page, so the fragment's code usually doesn't need to know that it runs in a fragment. Removing the element frees the context and everything in it.

Read more about the [gateway](https://web-fragments.dev/documentation/gateway/), the [elements](https://web-fragments.dev/documentation/elements/) and [reframing](https://web-fragments.dev/documentation/reframing/).

## What is and isn't isolated

| Separate for each fragment                     | Shared with the page                                              |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| JavaScript globals, modules, timers, framework | The document, viewport and main thread                            |
| Styles, through shadow DOM                     | Cookies, `localStorage` and other storage                         |
| Stack, build and deployment                    | URL and history, unless the fragment has its own `src` (as above) |

**This isolation prevents accidents, not attacks.** A fragment runs on your app's origin with the same privileges as your app, so only register fragments whose code you trust, including generated code. A security sandbox for untrusted fragments is being discussed in [#257](https://github.com/web-fragments/web-fragments/issues/257).

## How it compares

|                                         | Web Fragments                                                       | `<iframe>`                             | Module Federation        |
| --------------------------------------- | ------------------------------------------------------------------- | -------------------------------------- | ------------------------ |
| Separate JavaScript context             | Yes                                                                 | Yes                                    | No                       |
| Content flows with the page             | Yes                                                                 | No, it's a box                         | Yes                      |
| Shares the URL and history              | Yes                                                                 | No                                     | Yes                      |
| Server-rendered into the first response | Yes                                                                 | No                                     | Depends on the framework |
| Can share dependencies between apps     | Not by default, by design. Limited sharing is possible when desired | No                                     | Yes                      |
| Security boundary for untrusted code    | No                                                                  | Yes, if cross-origin or with `sandbox` | No                       |
| Needs a server-side piece               | Optional, it can run in a Service Worker (see below)                | No                                     | No                       |

Sharing dependencies makes downloads smaller, but couples the apps' versions and releases. Web Fragments chooses independence by default.

**Where the gateway runs:** as middleware on a server or at the edge, or, for apps on static hosting, in a [Service Worker](https://web-fragments.dev/documentation/service-worker/) in the browser. Middleware remains the preferred setup: a Service Worker doesn't pierce the first visit, and search engines don't see its fragments. [Deploying the gateway](https://web-fragments.dev/documentation/deployment/) compares the options.

## Compatibility and known limitations

- **Gateway:** Node.js 22 or newer (Express, Connect), Cloudflare Workers, Netlify Edge Functions, and Service Workers in Chromium, Firefox and WebKit. Other platforms with fetch-style middleware can use `getWebMiddleware()`, but aren't tested yet.
- **Browsers:** every change is tested in Chromium, Firefox and WebKit.
- **Frameworks:** Web Fragments is framework-agnostic. We've built demos with React, React Router, [Solid](https://github.com/web-fragments/solid-sierpinski-triangle-fragment), [Vue](https://github.com/anfibiacreativa/web-fragments-react-migration-path), Qwik 1 and 2, Angular and others.
- **Not supported yet:** Next.js fragments ([#290](https://github.com/web-fragments/web-fragments/issues/290)) and fragments inside fragments ([#238](https://github.com/web-fragments/web-fragments/issues/238)).
- **WebSockets:** a fragment's WebSockets reach its own server. On Node.js, that needs [one more line in your server](https://web-fragments.dev/documentation/gateway#websockets-on-nodejs).

## Learn more

- **Docs:** [web-fragments.dev](https://web-fragments.dev/), with a [glossary](https://web-fragments.dev/documentation/glossary/) and [troubleshooting](https://web-fragments.dev/documentation/troubleshooting/)
- **Samples:** [React app on Cloudflare Workers](https://github.com/web-fragments/web-fragments/tree/main/samples/pierced-react), [Netlify Edge Function](https://github.com/web-fragments/web-fragments/tree/main/samples/netlify), [Angular host with fragments on older Angular versions](https://github.com/web-fragments/web-fragments/tree/main/samples/angular), [Express and Connect servers](https://github.com/web-fragments/web-fragments/tree/main/samples/node-servers) and [a live chat with WebSockets](https://github.com/web-fragments/web-fragments/tree/main/samples/live-chat)
- **Videos:** [Web Fragments at Scale](https://www.youtube.com/watch?v=JY2Yjy2020I) and [more talks and interviews](https://web-fragments.dev/blog/web-fragments-resources)
- **Background:** [fate-sharing and micro-frontends](https://igor.dev/posts/fate-sharing-and-micro-frontends/), and the early research on [better micro-frontends](https://blog.cloudflare.com/better-micro-frontends) and [fragment piercing](https://blog.cloudflare.com/fragment-piercing)
- **New to micro-frontends?** Start at [microfrontend.dev](https://microfrontend.dev)

### Claude Code plugin

The plugin adds skills to [Claude Code](https://claude.com/claude-code) for creating, migrating, debugging and tuning fragments:

```
/plugin marketplace add web-fragments/web-fragments
/plugin install web-fragments@web-fragments
```

See the [list of skills](https://github.com/web-fragments/web-fragments/tree/main/ai-plugins/web-fragments-claude).

## Contributing

Contributions are welcome! Read the [contributing guidelines](https://github.com/web-fragments/web-fragments/blob/main/CONTRIBUTING.md) and the [code of conduct](https://github.com/web-fragments/web-fragments/blob/main/CODE_OF_CONDUCT.md), and say hi in **#development** on [Discord](https://discord.gg/dcgA8YxyCb).

## Credits

Web Fragments builds on the ideas, work and support of many others. Thank you to:

- **Google Cloud and their web platform team**, for pioneering some of the iframe isolation ideas many years ago. They inspired reframed, the isolation library inside Web Fragments.
- **The [Module Federation](https://module-federation.io/) project and team**, for proving the need for micro-frontends.
- **[Natalia Venditto](https://github.com/anfibiacreativa)'s [microfrontend.dev](https://microfrontend.dev)**, for researching and documenting many aspects of micro-frontends: the need for them, recommendations and best practices.
- **[Cloudflare](https://www.cloudflare.com/)**, for sponsoring the research and piloting the first ever deployment of Web Fragments in a mission-critical setting, which was instrumental in proving the validity of the overall approach.
- **The countless people from the web development community** who talked to us and shared their experiences and struggles with developing large web applications and adopting micro-frontends.
