---
title: 'Glossary'
layout: '~/layouts/MarkdownLayout.astro'
---

Learning a new framework comes with a lot of new terminology to learn. To make it easier, we have compiled a glossary of terms that are present in our documentation and other content.

## Fragment

An independent (mini) application exposed as an http endpoint.

## Fragment Endpoint

Is an http endpoint that hosts a fragment.
This endpoint hosts "component as a service".

## Application Shell (or app shell)

Existing legacy application, typically a single page application (SPA), that will have content migrated or modernized with Web Fragments.

## &lt;web-fragment&gt; element

The `<web-fragment>` element pin-points the location within an application shell, where the fragment should appear.

A `<web-fragment>` element either adopts an existing fragment if the shell application is just starting and the fragment was pierced into it, or fetches a new one from the gateway.

## Bound fragment

A fragment that shares (binds) `window.location` and the browser history with the application shell. Navigation inside the fragment updates the browser's address bar and history, and navigating the application (including the back and forward buttons) updates the fragment's route. A `<web-fragment>` without a `src` attribute creates a bound fragment. See [Shared Location API and History API](/documentation/location-and-history#bound-web-fragment).

## Unbound fragment

A fragment with its own `window.location` and history, independent of the application shell and of other fragments. Navigation inside it doesn't change the browser's address bar or history. A `<web-fragment>` with a `src` attribute creates an unbound fragment, initialized from that URL. See [Shared Location API and History API](/documentation/location-and-history#unbound-web-fragment).

## &lt;web-fragment-host&gt; element

The `<web-fragment-host>` element is an internal element produced by the gateway during piercing, and serves as the container element for a web fragment.

The `shadowRoot` of a `<web-fragment-host>` will contain all of the fragment's DOM elements.

Any scripts declared via `<script>` elements present in a fragment's shadowRoot, will be intercepted, and executed in an isolated context via a technique called `reframing`.

The inert script elements will be present in the shadow DOM, because their absence could interfere with proper execution of the application loaded via a fragment.

## Piercing (eager-rendering)

Piercing, or eager-rendering refers to the capability of Web Fragments to inline the fragment response in the initial HTML stream of a single page application (SPA) when a client makes initial request to this SPA.

Piercing dramatically improves user experience, and reduces [Largest Contentful Paint (LCP)](https://web.dev/articles/lcp) and enables users to interact with portions of your application much sooner.

## Portaling

It is a process through which the pierced (eagerly-rendered) fragment is moved into the DOM tree of the legacy application under the `<web-element>` with the same `fragment-id`.

## Reframing

The process through which we isolate the execution of fragment's scripts. Each fragment's code executes in its dedicated JavaScript context, whose lifecycle is attached to the lifecycle of the `<web-fragment>` element.

## Fragment realm

The JavaScript realm that a fragment's scripts run in: its `window`, its other globals and its built-in objects, such as `Array` and `Node.prototype`. Each fragment has its own, separate from those of the other fragments and from the host realm, the one of the page that embeds the fragments. See [Reframing](/documentation/reframing/).

## Reframed iframe

The hidden iframe that Web Fragments creates for each fragment to provide its [fragment realm](/documentation/glossary#fragment-realm). It never displays anything. It's an implementation detail, but you can see it in the browser's developer tools. See [Reframing](/documentation/reframing/).

## Nested iframe

An iframe that belongs to a fragment's own content: an `<iframe>` in the fragment's HTML, or one that its scripts insert, for example to embed a video or a payment form. See [Iframes inside a fragment](/documentation/reframing#iframes-inside-a-fragment).

## Shadow DOM

A web standard that encapsulates a subtree of the DOM and its styles. Web Fragments puts each fragment's DOM in a shadow root, so the fragment's styles and the application's styles don't collide. Learn more about the [Shadow DOM](https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_shadow_DOM) on MDN.

## Broadcast Channel API

A web API that lets fragments, and the application, post messages to each other over a named channel. See [Broadcasting events](/documentation/broadcasting-state) and the [Broadcast Channel API](https://developer.mozilla.org/en-US/docs/Web/API/Broadcast_Channel_API) docs on MDN.

## Fate-sharing

Fate-sharing is a design system principle that ensures that a system composed of many parts either works, assuming that all parts work, or a failure of any subsystem affects the whole system.

In Web frontend development this property is highly undesirable, and is increasingly becoming a problem for our ever-more-complex frontends developed by ever-growing teams and organizations.

One mistake by a team member responsible for a relatively insignificant feature, can result in a catastrophic performance regression or even functional failure of the entire application. The more developers, the more mistakes, the more frequent regressions and outages.

Check out [Fate-sharing and micro-frontends](https://igor.dev/posts/fate-sharing-and-micro-frontends/) blog post to learn more.

---

#### Authors

<ul class="authors">
    <li class="author"><a href="https://github.com/anfibiacreativa">anfibiacreativa</a></li>
    <li class="author"><a href="https://github.com/igorminar">IgorMinar</a></li>
</ul>
