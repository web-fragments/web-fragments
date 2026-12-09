---
'web-fragments': minor
---

feat(elements): dispatch `load` and `error` events on `<web-fragment>`

Like `<img>` and `<iframe>`, `<web-fragment>` now dispatches a `load` event once its fragment has loaded, or an `error` event (an `ErrorEvent` whose `error` property holds the reason) if the fragment's HTML couldn't be fetched or the fragment couldn't be initialized. Use them to show loading indicators and fallbacks, or to report fragment failures to your error monitoring. See [Load and error events](https://web-fragments.dev/documentation/elements#load-and-error-events).
