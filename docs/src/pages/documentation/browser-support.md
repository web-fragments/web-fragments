---
title: 'Browser support'
layout: '~/layouts/MarkdownLayout.astro'
updateDate: 2026-12-22
---

Web Fragments uses newer web platform APIs. This page lists the minimum browser versions and the APIs behind them, so you can check them against your own users.

## Baseline rule

We use [Baseline Widely available](https://web.dev/baseline) as our rule. A web platform feature becomes Widely available once all major browsers have supported it for 2.5 years. We may require a feature once it's Widely available, and anything newer needs a fallback.

Raising the minimum versions changes the environments Web Fragments supports, so it needs a changeset, like a change to our Node.js support.

## Minimum versions

| Browser                | Minimum version |
| ---------------------- | --------------- |
| Chrome and Edge        | **119**         |
| Firefox                | **123**         |
| Safari (macOS and iOS) | **17.4**        |
| Samsung Internet       | **25**          |

These versions cover about **93.4%** of global usage. Everything we require without a fallback has been available in Chrome, Firefox and Safari for at least 2.5 years.

We haven't run Web Fragments in browsers this old yet: our Playwright tests use current browser versions.

If you need to support an older browser, or know of an API missing from this list, please [let us know](https://github.com/web-fragments/web-fragments/issues/439).

## Required APIs

There's no fallback for these APIs, so Web Fragments doesn't work without them. The bold versions set the minimum in each browser.

| API                                                                                                                                | What we use it for                                       | Chrome / Edge | Firefox | Safari   |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------- | ------- | -------- |
| [`Promise.withResolvers()`](https://caniuse.com/mdn-javascript_builtins_promise_withresolvers)                                     | loading every fragment                                   | **119**       | 121     | **17.4** |
| [Declarative shadow DOM](https://caniuse.com/mdn-html_elements_template_shadowrootmode) (`shadowrootmode`)                         | pierced fragments in the server's HTML                   | 111           | **123** | 16.4     |
| [`Sec-Fetch-Dest`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Dest) request header              | the gateway tells page loads, iframes and assets apart   | 80            | 90      | 16.4     |
| [Constructable stylesheets](https://developer.mozilla.org/en-US/docs/Web/API/ShadowRoot/adoptedStyleSheets) (`adoptedStyleSheets`) | keeping styles while a pierced fragment moves into place | 73 / 79       | 101     | 16.4     |
| [RegExp lookbehind](https://caniuse.com/js-regexp-lookbehind)                                                                      | rewriting `html`, `head` and `body` selectors            | 62 / 79       | 78      | 16.4     |
| [`TextDecoderStream`](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoderStream) and stream piping                        | streaming a fetched fragment into the page               | 71 / 79       | 105     | 14.1     |
| [CSS cascade layers](https://caniuse.com/css-cascade-layers) (`@layer`)                                                            | default styles that apps can override                    | 99            | 97      | 15.4     |

Browsers send `Sec-Fetch-Dest` only to HTTPS and localhost URLs, so HTTPS or localhost is required for the gateway to tell request types apart.

## Optional APIs

We use these APIs when they're available and have a fallback when they aren't.

| API                                                                                   | Without it                                                                                        | Chrome / Edge | Firefox | Safari        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------- | ------- | ------------- |
| [`moveBefore()`](https://developer.mozilla.org/en-US/docs/Web/API/Element/moveBefore) | a pierced fragment is removed and inserted again, and we restore focus and selection where we can | 133           | 144     | not supported |
| [Navigation API](https://caniuse.com/mdn-api_navigation_currententrychange_event)     | we wrap the app shell's `history.pushState()` and `replaceState()`                                | 102           | 147     | 26.2          |

Apps and fragments can have requirements of their own beyond this baseline.

## Where the numbers come from

- Browser versions: [MDN browser-compat-data](https://github.com/mdn/browser-compat-data) 8.1.14
- Baseline status: [web-features](https://github.com/web-platform-dx/web-features)
- Usage: [Can I Use's data](https://github.com/Fyrd/caniuse/blob/main/fulldata-json/data-2.0.json) (StatCounter, November 2026), adding up all browser versions that have every required API. It covers 97.5% of global usage. The remaining 2.5% is untracked and counted as unsupported.
- The API list comes from searching the built `elements` bundle, including `writable-dom`, and the HTML that the gateway adds to pages.
