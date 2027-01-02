# Patches made by fragments

How Web Fragments keeps the patches that a fragment makes to browser APIs in that fragment, and why. Read this before you replace a browser API in reframed, or change how events reach a fragment.

- **Users read:** [Monkey-patching browser APIs in a fragment](https://web-fragments.dev/documentation/reframing/#monkey-patching-browser-apis-in-a-fragment) in the docs
- **Discussed in:** issues [400](https://github.com/web-fragments/web-fragments/issues/400) and [516](https://github.com/web-fragments/web-fragments/issues/516)
- **Code:** `packages/web-fragments/src/elements/reframed/`, see the [code map](#code-map)

## Summary

Apps, and the libraries they use, monkey-patch browser APIs: zone.js wraps `addEventListener()`, Angular replaces `event.stopPropagation`, analytics tools wrap `navigator.sendBeacon`. **A fragment's patch has to work for that fragment, and nobody else may see it.** We expect the app to patch correctly, and don't try to repair patches that would break a page of its own.

Most of that comes for free, because a fragment has a realm of its own, the hidden iframe's. There are two ways to lose it:

- **reframed replaces a native member in a way that can't be patched**, for example as a locked property of the fragment's `document`. The patch then throws, or is ignored.
- **The fragment gets an object that the app shell uses too.** The patch then changes the app shell.

## Rules

1. **Neither ignore a fragment's patch, nor let it through** to the host realm or another fragment. If neither is possible, it's a [known gap](#known-gaps), and the docs say so.
2. **A replacement is where the native member is, and as patchable.** Most members are on a prototype, not on the object.
3. **reframed calls the browser's own methods in the fragment realm.** Its code runs after the fragment's scripts, and must not trigger their patches. Get the methods from the host realm, or before the fragment's code runs.
4. **reframed's listeners sit below the fragment's patches.** A fragment's patch to `addEventListener()` sees each call of the fragment once, with the fragment's own `window` or `document`, and never the calls that reframed makes.
5. **Never patch the host realm to isolate a fragment.** It would slow down and endanger an app that has nothing to do with the patch.

## How it works

### Members of `document` and `window`

`patchMembers(target, patches)` finds where the browser defines a member, usually `Document.prototype`, and replaces it there. The replacement checks `this`: for the fragment's own `document` it does what reframed needs, and for others, such as one from `createHTMLDocument()`, it calls the native member.

`imitate()` gives a replaced method the name, `length` and prototype of the native function. **Why?** Libraries check these, and web-platform-tests found that errors otherwise look like they come from another realm. For the same reason, the copies of the app shell's `Node` and `Element` methods, such as `appendChild()`, have the app shell's `Function.prototype`: their errors come from there.

### Objects of the app shell that a fragment needs

| Object                                                                                                             | What the fragment gets                                                                                        | Helper                      |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `navigator`, `visualViewport`                                                                                      | Its own object, whose members act on the app shell's                                                          | `delegateMembers()`         |
| `MutationObserver`, `IntersectionObserver`, `ResizeObserver`, `CSSStyleSheet`                                      | A subclass with a prototype of its own. It creates the app shell's kind of object, because the DOM needs that | `subclassHostConstructor()` |
| Objects that the app shell's document creates for it: `TreeWalker`, `NodeIterator`, `MediaQueryList`, style sheets | The object itself, with the prototype of the fragment realm                                                   | `adopt()`                   |

`adopt()` works because the browser's methods accept objects of any realm. It isn't used for elements and events: the app shell can see those, so their prototype isn't the fragment's to choose.

### Events

The app shell and the fragment get the same event object, because the fragment's DOM is in the app shell's document. So `event-patches.ts` puts a fragment's patches on the event only while the fragment's listeners run:

```text
app shell's listener     event.stopPropagation is native
fragment's listener A    patches event.stopPropagation  ── afterwards, the patch is taken off and remembered
fragment's listener B    the patch is put on again      ── afterwards, it's taken off again
app shell's listener     event.stopPropagation is native
```

- **What counts as a patch:** a property that hides a built-in member. Others, such as `event.handled = true`, are how code passes information along with an event, so everybody sees them. The exception is a property that is added in the same call as a patch. Libraries mark the events that they patched this way, and the mark would stop the app shell's copy of the library.
- **Properties are always configurable.** Angular defines `stopPropagation` as a locked property, which could never be taken off. So the fragment's `Object.defineProperty()` and its relatives unlock what they define on an event.
- **The browser gets an object of the fragment realm as the listener**, with a `handleEvent()` method. The browser goes by the realm of that object: it reports errors to the fragment's `window.onerror`, and stops calling the listener once the fragment is gone. A function made by reframed would belong to the host realm.
- **Events that only the fragment gets aren't touched**, such as those of an `XMLHttpRequest`, an `AbortSignal`, or `load` on its `window`. Nobody else can see their patches, so they stay.

**Why don't the patches last after an `await`?** By then the event has moved on to the app shell's listeners, or the app shell has kept it for its own asynchronous code. There is no moment that belongs to the fragment alone.

### `addEventListener()`

Listeners on the fragment's `window`, `document`, `<html>` and `<body>` have to be registered on other targets, see the [event registration notes](../packages/web-fragments/test/playground/reframed-event-registration/spec.md). reframed does that in one place, `EventTarget.prototype` of the fragment realm, before any of the fragment's code runs. Whatever the fragment patches goes on top. So no object gets an `addEventListener()` of its own, not even `<body>`, `<html>` or a media query list: it would hide the fragment's patch.

### Running scripts

Reframed copies each script of a fragment into the hidden iframe, see [script execution](../packages/web-fragments/src/elements/reframed/SCRIPT-EXECUTION.md). The copies belong to the fragment realm, so `copy.setAttribute()` would call the fragment's patch. Call the native methods in `scripts.ts` instead. **Elements for the iframe's own document need them too:** the patched `createElement()` is on `Document.prototype`, and creates elements in the app shell's document.

A script can patch `CSSStyleSheet.prototype`, and the browser may have created style sheets before that. So `adoptStyleSheets()` runs before each script.

## Known gaps

- `Element.prototype`, `Event.prototype` and so on: the fragment's elements and events belong to the host realm, so its patches to these prototypes don't apply to them ([470](https://github.com/web-fragments/web-fragments/issues/470)).
- Objects behind `navigator`, such as `navigator.clipboard`, are the app shell's.
- Patches to a shared event that are made before it's dispatched, after an `await`, or in a handler such as `element.onclick`, are visible to the app shell.
- If the app shell locks a member of an event first, a fragment that defines the same member gets an error.
- A patch to a style sheet object itself can be lost when a pierced fragment moves into its `<web-fragment>`. The browser creates a new one.
- Event handler properties of the window and the document, such as `window.onresize`, have accessors that all fragments share, because there are more than 200. A fragment that marks such an accessor function with a property marks it for all fragments.
- `history`: patches to `History.prototype` are ignored ([516](https://github.com/web-fragments/web-fragments/issues/516)).

## Code map

| File                | What to find there                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `realm-patches.ts`  | The helpers: `patchMembers()`, `delegateMembers()`, `subclassHostConstructor()`, `adopt()`, `imitate()` |
| `event-patches.ts`  | `isolateEventPatches()`, which wraps the fragment's listeners                                           |
| `iframe-patches.ts` | Uses both: everything that reframed replaces in the fragment realm                                      |
| `scripts.ts`        | The browser's methods that reframed uses in the fragment realm, such as `nativeDispatchEvent`           |

## Changing it

**To replace another browser API**, use a helper of `realm-patches.ts`, and add the member to the `fragment-monkey-patching` playground scenario. One of its tests fails for every locked property that reframed adds to the fragment's `window` or `document`.

| Test                                       | Covers                                                               |
| ------------------------------------------ | -------------------------------------------------------------------- |
| `test/playground/fragment-monkey-patching` | All of the above, with two fragments and an app shell                |
| `test/playground/zone-js`, `zone-js-host`  | zone.js in the fragment, in the app shell, and in both, in any order |
| `samples/tests/angular.spec.ts`            | Angular's own event patches, with an Angular app shell and fragment  |
| `pnpm wpt dom events`                      | That the replacements still behave like the native members           |

- **Test in all three browsers.** They differ in when they create style sheets, and in what happens to the listeners of a removed iframe.
- **Watch the memory.** Every function is created once per fragment. `delegateMembers()` exists because `patchMembers()` took too much for the many members of `navigator`. For the same reason it doesn't imitate getters, and uses the host realm's native ones, which exist once per page.

## Design log

The newest entry comes first. Add one when the design changes.

### 2027-01: Adapted to the new script execution ([#467](https://github.com/web-fragments/web-fragments/pull/467))

The browser now runs a fragment's scripts on its own schedule, and reframed works with the iframe's document much more. Creating its elements with `Document.prototype.createElement` of the fragment realm put them in the app shell's document, and 39 tests failed. Media query lists had methods of their own, to remove their listeners with the fragment, which hid the fragment's patches. `match-media.ts` now gets told about the listeners instead.

### 2026-12: One rule for all patches ([#521](https://github.com/web-fragments/web-fragments/pull/521))

An Angular app shell and an Angular fragment threw an error for each click, because both locked `event.stopPropagation` ([400](https://github.com/web-fragments/web-fragments/issues/400)). Looking at every patch that reframed makes showed more of the same kind. Tried on the way, and dropped:

- **A `Proxy` around each event.** Native methods such as `dispatchEvent()` don't accept a proxy, and the fragment would get a different object than the one it dispatched.
- **Putting the patches back on the event after it was dispatched**, so that they also work in asynchronous code. The app shell can still use the event then, and saw them.
- **Wrapping listeners in functions.** They belong to the host realm, so errors in a fragment's listener went to the app shell's `window.onerror`.
- **Registering reframed's listeners through the fragment's patched `addEventListener()`**, as reframed did before. It made zone.js work, but a fragment's zone.js also saw the app shell's `window` and `document`, and mixed up its listeners with those of the app shell's zone.js. With reframed below the patches, zone.js works without that.
- **Isolating all events**, also those that only the fragment gets. Their patches then got lost after an `await` for no reason.
