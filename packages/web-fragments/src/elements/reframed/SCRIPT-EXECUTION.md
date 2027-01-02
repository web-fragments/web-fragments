# Script execution

How Web Fragments loads and runs the scripts of a fragment, why it works that way, and how to change it. Keep this document up to date with the code: it's the first thing to read for anyone, person or coding agent, who works on script execution.

- [SCRIPT-EXECUTION-COVERAGE.md](./SCRIPT-EXECUTION-COVERAGE.md) lists every way to run a script that we know of, with a link to its specification, whether it works in a fragment, and its test.
- [The tests](../../../test/playground/script-execution/README.md) explain how to add a case.

## The problem

A fragment is a web page that is shown inside of another one. Its DOM and its code live in two different documents:

|                       | Host realm                                                   | Fragment realm                                                    |
| --------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------- |
| What it is            | the window of the app shell                                  | the window of a hidden, same-origin iframe, one for each fragment |
| What it has           | the fragment's DOM, in a shadow root, where it's displayed   | the fragment's JavaScript: its globals, modules, timers, workers  |
| What the browser does | runs any script that is connected to this document, **here** | runs any script that is connected to this document, **here**      |

A browser runs a script in the realm of the document that the script element is in. The script elements of a fragment have to be in its DOM, because pages look for them there (`document.currentScript`, `document.scripts`, `script.parentNode`). So without our help, each of them would run in the host realm, where it would see the app shell's globals and could break it.

So we have two jobs. We have to keep the browser from starting the scripts in the fragment's DOM. And we have to make it start a copy of each in the iframe, at exactly the time at which it would have started the original.

## Goals

In this order:

1. **Correct.** A page does the same as a fragment as it does on its own, in the same browser. If browsers differ from the specification or from each other, then so does the fragment.
2. **Fast.** Code of a fragment runs at native speed once it's loaded. Loading a fragment costs as little as possible.
3. **Complete.** Every way to run a script works, unless it would cost the other two. The exceptions are listed with their reason, and we decide about them one by one.

## Principles

**Let the browser do it.** The HTML specification of when a script runs is long, and browsers differ in details. We don't implement it. We bring the browser into a situation in which it does the same thing by itself, in the iframe. When something doesn't work, first look for a way to make the browser do it, and only then write code that decides when a script runs. There is no interpreter, and we don't rewrite the code of scripts.

**A script that could still start is never connected to the main document.** This is the invariant that keeps code out of the host realm. All ways into the fragment's DOM neutralize the script before it gets there, by [marking it as already started](#neutralizing-a-script). It's checked by name and namespace, never with `instanceof`, because a node can belong to any realm.

**The fragment sees its own script elements.** What runs in the iframe is a copy. `document.currentScript`, the target of `load` and `error` events, `document.write()` and violation reports all refer to the element in the fragment's DOM.

**Few patches in the host realm.** The app shell and all fragments share the prototypes of the host realm, so a patch there costs everyone, and can break code that we've never seen. Script execution uses only the insertion methods that [main-patches.ts](./main-patches.ts) patches (`appendChild()`, `append()`, `before()` and so on). Think of a new one as the last resort, and discuss it first. Patches in a fragment's realm affect only that fragment.

**Pay only for what's used.** Most insertions have nothing to do with scripts, most pages don't use `document.write()`, and most data blocks never become scripts. The code checks for those cases first.

## Overview

We keep the browser from running a fragment's scripts where they are displayed, in the host realm, and write a copy of each into the document of the fragment's hidden iframe. The HTML parser of that document runs the copy in the fragment realm, when the script would have run on a page of its own.

```mermaid
sequenceDiagram
  box transparent Host realm: the app shell's window
    participant dom as Fragment's DOM<br>(shadow root)
    participant lib as Web Fragments<br>(reframed)
  end
  box transparent Fragment realm: a hidden iframe
    participant parser as Browser's<br>HTML parser
    participant code as Fragment's<br>code
  end
  lib->>parser: 1. open the document
  %% the two transparent rectangles only add space around the loop
  rect transparent
  rect transparent
  loop for each script in the fragment's HTML
    lib->>dom: 2. if fetched fragment, add the HTML before the script
    lib->>dom: 3. neutralize the script, so it never runs here
    lib->>parser: 4. write a copy of the script
    parser->>code: 5. run it now, or keep it for later
    code->>dom: reads and changes the DOM
    parser-->>lib: 6. ready for more HTML
  end
  end
  end
  lib->>parser: 7. close the document
  parser->>code: run the deferred scripts and modules,<br>fire DOMContentLoaded and load
```

1. **Open** the iframe's document, so that its parser waits for HTML.
2. **Add the HTML** up to the next script to the fragment's DOM, if the fragment is [fetched](#fetched-fragments). If it's [pierced](#pierced-fragments), the browser has done that already, as part of the app shell's page, and the gateway has made its scripts inert.
3. **[Neutralize](#neutralizing-a-script) the script.** It stays in the fragment's DOM, where code looks for it, but the browser never runs it there.
4. **Write a copy** of the script into the iframe's document.
5. **The parser decides** when the copy runs: right away, once it's downloaded, or at the end for `defer` and modules.
6. **Go on** with the next script when the parser is ready for more. It waits for a blocking script, and not for an `async` one.
7. **[Close](#the-end-of-the-html)** the document at the end of the HTML. The browser runs the deferred scripts and modules, then fires `DOMContentLoaded` and `load`.

A script that the fragment's code inserts later doesn't need the parser: we insert its copy into the iframe's document, and the browser runs it. These are all the ways for code to get into a fragment:

| How a script gets into a fragment                                  | What makes it run                                                                      | Where                                                        |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| It's in the fragment's HTML                                        | the [parser of the iframe's document](#scripts-in-the-fragments-html)                  | [fragment-document.ts](./fragment-document.ts)               |
| Code inserts it with a DOM method                                  | [inserting a copy](#scripts-that-code-inserts) into the iframe's document              | [script-execution.ts](./script-execution.ts)                 |
| It's in the DOM already, and code gives it a URL, a text or a type | [the same change of a copy](#scripts-that-run-later)                                   | [script-execution.ts](./script-execution.ts)                 |
| `document.write()`                                                 | [the parser](#documentwrite), like the HTML of the fragment                            | [fragment-document.ts](./fragment-document.ts)               |
| `onclick="..."`, `<a href="javascript:...">`                       | [the browser compiles it](#event-handler-attributes-and-javascript-urls) in the iframe | [event-handler-attributes.ts](./event-handler-attributes.ts) |
| `import()`, `eval()`, `setTimeout('...')`, workers, WebAssembly    | nothing: the code runs in the iframe, so these are the iframe's own                    |                                                              |

## Neutralizing a script

A browser marks a script as "already started" when it [prepares](https://html.spec.whatwg.org/multipage/scripting.html#prepare-the-script-element) it, and never runs it again, wherever it's moved. It does that even in a document where scripting is disabled. So `markScriptAsStarted()` in [scripts.ts](./scripts.ts) connects the script to such a document for a moment, and puts it back. The element isn't changed in any other way, so nobody can tell, except by cloning it: a clone is marked too. That's why a copy is made first, and why a script that hasn't run yet gets a `cloneNode()` of its own.

[Data blocks](https://html.spec.whatwg.org/multipage/scripting.html#data-block), such as `<script type="application/json">`, aren't marked. The browser doesn't mark them either, and cookie consent tools rely on that to run them later.

When a script gets marked depends on who adds it to the fragment's DOM:

- **Fetched fragments, and scripts that code inserts:** the library adds them itself, so it marks each script before it gets into the fragment's DOM.
- **Pierced fragments:** the browser parses them as part of the app shell's page, and would run their scripts before any of our code. So it takes two stages:
  1. **On the server, the gateway makes them inert.** It gives each script `type="inert"`, and keeps the original type in `data-script-type`. The browser doesn't know that type, so it treats the script as a data block, and neither downloads nor runs it.
  2. **In the page, the library marks them as started.** It restores the original type, which doesn't make a browser run a script that is in the page already, and then marks the script as above. It does that for all scripts that have arrived before it runs the first one, so that the fragment's code doesn't see them inert. Scripts that [arrive later](#html-that-arrives-late) follow as soon as they are complete.

The copy that goes into the iframe's document isn't marked, so it runs there.

## Scripts in the fragment's HTML

This is the center of the design. A browser's HTML parser decides when a script in the HTML runs: it waits for some, puts others in a list for later, and downloads them all ahead of time. We make the parser of the iframe's document do that.

1. `FragmentDocument.open()` calls `document.open()` on the iframe's document, whose parser now waits for HTML from `document.write()`.
2. When it's a script's turn, `runParserScript()` writes a copy of its tag, `<script defer src="...">`, into the iframe's document. The parser handles it like any other: it runs an inline script right away, waits for an external one, and adds deferred scripts and modules to its list.
3. After an external script we also write a marker element. If the marker is in the document when `document.write()` returns, then the parser didn't stop at the script. If it isn't, the parser waits for the script, so we stop too, until the script's `load` or `error` event. If the parser hasn't reached the marker in the task after that, a `MutationObserver` waits for it, and not a loop: `window.stop()` ends the parser, so the marker can stay away for good.
4. At the end of the HTML we close the parser. The browser then runs the deferred scripts and modules in order, and fires `DOMContentLoaded` and `load`.

So blocking, `defer`, `async`, modules with top-level await, import maps, `nomodule`, integrity, nonces, `'strict-dynamic'`, `document.readyState` and the order of all of it are the browser's own.

When a script runs, the fragment's DOM has to contain all of the HTML before it, and nothing that comes after it. How that works depends on how the HTML gets there: see the next two sections.

### Between two inline scripts

The microtasks of an inline script, such as its promise callbacks, have to run before the next script. The library could wait for the next task, but then the browser can render in between, which takes WebKit 0.1 ms for each script.

`endOfMicrotasks()` stays in the same task. When a browser dispatches an event, it runs all microtasks after each listener. So the event that starts a task of the library has 32 listeners, and after each script we continue in the next one. When they are used up, or after 8 ms, the library waits for a new task, so that the browser can render and handle input.

### Fetched fragments

`<web-fragment>` fetches the HTML and streams it. `HtmlInput` in [fragment-document.ts](./fragment-document.ts) holds the HTML that isn't parsed yet, and hands it to `HtmlMirror` in [html-mirror.ts](./html-mirror.ts), which takes what's in front of the end of the next script. The mirror:

- finds the end of the script with `HtmlScanner` in [html-scanner.ts](./html-scanner.ts). `</script>` can also be part of a comment, an attribute or a text, so the scanner follows the tokenization rules of the HTML standard. A few things depend on the elements around a tag, such as whether `<title />` closes itself, as it does in an SVG. Then the mirror looks at what the parser did, and tells the scanner.
- writes the HTML into a second document, the source, which has no window, so nothing loads or runs in it. This is the only way to use the browser's incremental parser.
- copies the new nodes into the fragment's DOM, in as few insertions as possible. Then it returns the script, which runs before any more HTML is parsed.
- also stops at stylesheets, because [scripts wait for them](#stylesheets).
- leaves out scripts, styles and templates until they are complete, because browsers look at their content when they are inserted.
- adds the content of `<noscript>` to the source as text. Without a window, scripting is disabled there, and the parser would create elements.
- repeats what the parser moves. It puts what isn't allowed in a table in front of the table, so the mirror also looks for new nodes there. For misnested tags such as `<b>1<p>2</b>3`, it moves elements that are open, with everything that scripts have added to them.
- adds custom elements one by one, so that their constructors see the elements before them, and their callbacks see all attributes. For the callbacks, the observed attributes are set last, so `outerHTML` can have them in another order than the HTML.
- puts the content of `<template for="name">` between `<?start name="name">` and `<?end>`, as Chromium does. The source has no such markers, so its parser leaves the template alone. The mirror then treats the content of the template like that of an element that is somewhere else, as it does for a declarative shadow root.

While the parser waits, [preloader.ts](./preloader.ts) parses the HTML that has arrived, and preloads its scripts, stylesheets and images, as a browser does. That includes the elements that the source has already and the mirror hasn't copied yet, such as those between a stylesheet and the next script.

_Why a source document, and not `setHTML()`, `streamHTML()` or a parser in the fragment's DOM?_ The new streaming methods are only in Chromium, and can't stop at a script. The parser of the main document can't be used once the page has loaded.

### Pierced fragments

The gateway has put the HTML into the response of the app shell, so the browser parses it. `executeScriptsInPiercedFragment()` in [script-execution.ts](./script-execution.ts) goes through the scripts in document order, and runs each of them as above.

Scripts can see the elements that follow them, which they couldn't on a page of their own. They can't see the _scripts_ that follow: each of those is replaced by a hidden `<wf-script>` element until it's its turn. Loaders find their own tag by looking for the last script of the document, and consent tools block scripts by watching them being inserted, so both need that.

The library puts the fragment into its `<web-fragment>` as soon as the first script has to wait, and doesn't let users wait for slow scripts.

#### HTML that arrives late

Most app shells start the library in a module script, which runs when the whole page has arrived. But one that starts it earlier gets a fragment whose HTML is still arriving:

```html
<!-- runs as soon as it has loaded -->
<script type="module" async src="/start-web-fragments.js"></script>
```

Then the scripts run as they arrive, and the deferred scripts, `DOMContentLoaded` and `load` wait for the end of the HTML, as on a page. The browser goes on adding the HTML to the element that it was parsing, also after the library has moved the fragment into its `<web-fragment>`. `PiercedHtml` in [pierced-html.ts](./pierced-html.ts) watches the fragment's DOM with a `MutationObserver`, whose callback runs right after the parser has added something, and answers two questions that the DOM doesn't:

- **Has a script arrived completely?** The browser adds a script when it gets to the start tag. If we restored its type before the end tag is there, the browser would run it in the host realm. At the end tag, [the browser makes an inert script "force async"](https://html.spec.whatwg.org/multipage/scripting.html#prepare-the-script-element), so its `async` property turns from `false` to `true`. That doesn't show if the script has an `async` attribute, so the gateway renames that one to `data-script-async` on inline scripts. No event tells us about it: it's usually so in the next task, and otherwise we look again every 20 ms.
- **Has the fragment arrived completely?** The gateway adds an empty `<wf-end hidden>` behind the fragment, which the library removes as soon as it sees it. Waiting for the end of the page isn't enough, because the app shell can take long to send what comes after the fragment. The end of the page is what we go by if there is no `<wf-end>`, for example because the gateway has an older version, or because the HTML of the fragment ends in the middle of a comment.

If the library starts even before the fragment, the elements must not take a fragment that is on its way for one that isn't there, or they'd request it a second time. [pierced-page.ts](../pierced-page.ts) has what they need for that:

- **A pierced element that the parser has just added is still empty.** The parser connects `<web-fragment-host>` at its start tag, before it attaches the shadow root with the fragment. The gateway marks the element with `data-piercing`, so it waits for its `<wf-document>`.
- **A `<web-fragment>` can be there long before its fragment**, which comes at the end of the body if the app shell's own HTML has no such element. The gateway adds `data-wf-pierced="<fragment-id>"` to its `<style>` at the start of the page's head, so the element waits. It gets no shadow root before, because the parser could then not attach the pierced one.

Nothing tells us when the parser attaches a shadow root, so both look for it in the next task, and then every 20 ms. Once the page has arrived, an element without a pierced fragment fetches it. The price is that a slow app shell now holds back a fragment at the end of its body, which the element would have fetched and shown earlier. We prefer that to a fragment that is requested or runs twice, and an app shell with a `<web-fragment>` in its HTML doesn't have the problem.

Two things differ from a page. Stylesheets that the fragment's code adds while the HTML arrives hold back the scripts after them, like those in the HTML, because we can't tell them apart. And a script can see elements after it if they arrived together.

The `streamed-pierced-scripts` scenario sends the HTML in parts. WebKit runs async scripts only when the page has been parsed, so an app shell there has to start the library with `import()` in a classic script to be early.

#### Nested iframes

A browser loads an iframe in the HTML only once the parser-blocking scripts above it have run, so these can listen for the message that it sends when it's ready. But the browser has parsed a pierced fragment, with its iframes, before our copies of the scripts run. So the gateway holds back the nested iframes below the first such script: it sends their `src` and `srcdoc` as `data-inert-src` and `data-inert-srcdoc`. Until then the browser shows an empty page in them, and Firefox and WebKit fire a `load` event for it, so `onload` is held back too, as `data-inert-onload`. `executeScriptsInPiercedFragment()` puts them back when it gets to the iframe, see [held-back-nested-iframes.ts](./held-back-nested-iframes.ts).

Chromium loads an empty page into an iframe that it parsed without a URL, one task later, and that cancels what we load before. So while the page is still arriving, we wait for a task first. If the library never starts, these iframes stay empty.

### The end of the HTML

When a script calls `document.close()`, browsers do all that happens at the end of a page within the call: they run the deferred scripts and fire the events. No microtask runs until the call returns, so promises of one deferred script would resolve after the next one ran. Nothing like that happens when a page ends by itself.

So `#closeInParserTask()` first writes an external script that is empty (`wf-closing-script`, a `blob:` URL), and closes the parser while it waits for that. The parser then reaches the end in a task of its own. This costs 1 to 2 ms, so it's skipped if the fragment has no deferred scripts and doesn't listen for the events. It's also skipped if the fragment has a Content Security Policy but no nonce, as the policy would block the script. The gateway adds `<meta name="web-fragments:csp">` to the iframe's document to tell us.

The iframe's document has none of the images, stylesheets and iframes of the fragment, so its `load` event would come too early. [load-event.ts](./load-event.ts) holds it back with a nested iframe whose document stays open until all of them have loaded. That one is in a shadow root, which keeps it out of `window.frames`, so the fragment's code doesn't find it. An image is `complete` a bit before its own `load` event, so we remember which images have fired theirs. We look for elements that load when the HTML ends, at `DOMContentLoaded`, after each script that loads later, and whenever all that we knew of have loaded, because their handlers can add more.

App shells hide placeholders and spinners when `<web-fragment>` fires `load`, so nothing may hold the event back forever. The app shell's own `load` event doesn't wait for the scripts of a fragment. `onSettled()` in [resource-events.ts](./resource-events.ts) tells us when an element loaded or failed to load. It has a listener that comes before those of the page, which could stop the event, and it notices when a script removes the element. We wait at most ten seconds for an iframe, or as long as the fragment's `nestedIframeLoadTimeout` says: no event or property tells us that it won't load, for example because its response is a download or has no content. We also can't see whether an iframe with a cross-origin page is still loading, so we wait only for those that haven't left their first, empty document, and for those that we loaded ourselves because the gateway [held them back](#nested-iframes).

## Scripts that code inserts

The browser runs the scripts in inserted nodes after all of the nodes are inserted, in document order. `reframedDomInsertion()` in [script-execution.ts](./script-execution.ts) handles all patched insertion methods:

1. For each script in the nodes, make a copy in the iframe's document and mark the original as started.
2. Insert the nodes, in a single call of the browser's own method.
3. For each script that is still connected, bring its copy up to date (an earlier script can have changed it), and insert the copy into the iframe's `<head>`. The browser runs it.

The copy has only the attributes that have to do with loading, so `id`, `onload` and `data-*` attributes aren't duplicated. `script.async`, which no attribute shows, is copied too, as loaders set it to `false` to keep the order of scripts.

The copy fires `load` and `error`. A listener on the iframe's document dispatches them again on the original.

Three kinds of objects that the fragment's code inserts with are objects of the iframe's realm, so their methods are patched there, and the host realm's prototypes stay as they are:

- nodes that the fragment's code reached first, in Chromium: `initializeMainContextPatchesInFrame()` installs the patched methods of the host realm on the iframe's prototypes too
- the ranges that the fragment creates: `insertNode()` and `surroundContents()`
- the shadow root that a custom element of the fragment attaches to itself: `append()`, `prepend()` and `replaceChildren()`. In Firefox and WebKit only if it attaches it before it's inserted, as in its constructor. Any other shadow root is an object of the host realm, where these three methods aren't patched: a [known gap](./SCRIPT-EXECUTION-COVERAGE.md#shadow-root-methods).

### Scripts that run later

A script without a URL and without text doesn't run when it's inserted. It runs when code sets `src` or adds text. And a data block runs at the next change after its type has become `text/javascript`, for example. `watchScript()` handles both:

- It repeats every change of the script on a connected copy, so that the browser decides which change makes it run.
- The members that code usually uses for that, such as `src` and `textContent`, are overridden on this one element, so that the script runs within the call. All other changes are found by a `MutationObserver`, a microtask later.

## document.write()

`document.write()` adds HTML right after the script that calls it, as if it had been in the page. The fragment's `document.write()` puts the text at that point into the `HtmlInput`, and parses it like the rest of the HTML, before the call returns. So incomplete tags and nested calls work, and external scripts that were written block the parser. If the call comes from:

- **an inline script, or an external one that the parser waits for:** the text is inserted after the script.
- **an async, deferred or module script:** the call is ignored, as browsers do.
- **code that runs after the page has loaded:** the call replaces the page. `openReplacement()` clears the fragment's DOM and starts with a new `HtmlInput`. The app shell isn't affected.

The browser parses the HTML of a pierced fragment, and not the `HtmlInput`, so what a script writes is parsed on its own. A script can't write a tag that swallows what follows it.

## Event handler attributes and javascript: URLs

The browser compiles `onclick="..."` when the event fires for the first time, in the realm of the element's document. That's the main document, so the code would run in the host realm. In [event-handler-attributes.ts](./event-handler-attributes.ts):

- A capture listener on the shadow root, one for each type of event, goes through the elements that the event is about to pass. If one of them has an attribute that isn't compiled yet, it compiles it, and sets the result as the element's `onclick`.
- Elements in the HTML are compiled when they are parsed, as images can fire `load` without passing the shadow root.
- To compile an attribute, `FragmentDocument.compileEventHandler()` sets it on an element of the same kind in the iframe, and reads the handler from there. The browser applies the fragment's Content Security Policy, and reports syntax errors. The handler can use the properties of its element and form as variables, so the prototypes of the elements in the iframe are proxies for the real ones.
- For a link or form with a `javascript:` URL, the iframe becomes the target for the time of the click.

## Stylesheets

A script can read styles, so the parser doesn't run it until the stylesheets before it are loaded. The iframe has no stylesheets, so [stylesheets.ts](./stylesheets.ts) implements this. We wait at the stylesheet, and not at the next script: a browser doesn't render until stylesheets are loaded, but doesn't wait for those in a shadow root, so the user would see unstyled content.

## Policies

**Content Security Policy.** The policy of the fragment is the one of the iframe's document, `fragmentRealmHeaders` in the gateway's config, or a `<meta>` element in the fragment's HTML, which is copied. The scripts of the HTML are inserted by the parser and have their nonce, so hashes, nonces and `'strict-dynamic'` work. The policy of the app shell doesn't apply to a fragment's scripts, but it has to allow the iframe (`frame-src`).

**Trusted Types.** The library writes HTML and script text that comes from the fragment's own page. It uses a policy with the name `web-fragments` in the realm of the fragment. If the fragment's Content Security Policy has a `trusted-types` directive, then the directive has to include the name. What the fragment's own code passes to `document.write()` is checked by its own policies.

## Removing a fragment

A fragment lives as long as its `<web-fragment>` is in the document. When the element leaves the document, the library removes the fragment's iframe. The browser then stops the timers of the fragment and the scripts that are still loading, and releases the memory of the realm. The element lets go of the `<web-fragment-host>` that holds the fragment's DOM, so it's empty, like an iframe that was removed. If it's inserted again, it loads the fragment from the start, in a new `<web-fragment-host>` with a new iframe, and fires `load` or `error` again.

A move isn't a removal. The browser calls `disconnectedCallback()` and then `connectedCallback()` of a custom element when the app shell moves it or one of its ancestors, with `appendChild()` or with `moveBefore()`, and when the library moves a pierced fragment into its `<web-fragment>`. Both calls happen before the code that moves the element returns. So `disconnectedCallback()` of both elements only queues a microtask, and that microtask destroys the fragment if the element is still not in the document. A fragment that is moved keeps its realm, its state, its timers and its listeners, and its HTML goes on streaming. Code that removes the element, waits, and inserts it later gets a new fragment. The price is that the iframe of a removed fragment is in the document until that microtask, which is before any other task runs.

What the browser does to moved elements still happens to the fragment's DOM: an iframe in it loads again, and so does a stylesheet, unless the app shell moves the element with `moveBefore()` in a browser that keeps their state.

Moving the element into another document, such as the one of an iframe of the app shell, isn't a move. The element is still connected over there, so the microtask wouldn't destroy the fragment, while the fragment's iframe and what it registered in the host realm stay behind. And nothing tells an element that its document is gone, so the fragment would run on. `adoptedCallback()` of `<web-fragment>` therefore lets go of the fragment, and the element gets a new one only once it's back in the document that it left. It takes the documents from the arguments of the callback: `ownerDocument` is patched for the elements in a fragment's DOM, and a `<web-fragment>` can be one of them.

A bound `<web-fragment>` that fails as a duplicate lets go of its fragment too. It can still have one: the app shell took it out of the document, inserted another bound element, which took its place, and inserted it again in the same task, which is a move. Without that, two bound fragments would share the location of the page.

The same `AbortSignal` that ends the fragment's listeners in the host realm ends its loading. `reframed()` passes it to the `fetch()` of the fragment's HTML and to the `pipeTo()` of the response, so the browser gives the request up, as it does for an iframe that is removed. Pass it as an option of the call: WebKit loses the signal of a `Request` object. From then on the fragment reports nothing: the promise behind the `load` and `error` events of `<web-fragment>` never settles, because an iframe that was removed fires neither. The signal is aborted with one `AbortError` for all fragments, which is created when the module loads. `abort()` without a reason creates an exception each time, and in Chromium the stack data of that exception keeps the fragments that the app shell removed in the same loop in memory for as long as one of them leaks.

Releasing the memory only works if nothing in the host realm refers to the fragment's realm anymore. Some APIs of the fragment are those of the main window, because the hidden iframe has no size and renders no frames: its events (such as `resize`), `requestAnimationFrame()`, `matchMedia()`, and an `IntersectionObserver` whose root is the document. All of them end when the fragment's `AbortSignal` is aborted. If you add another API of the main window that calls back into the fragment, do the same, and extend the `fragment-destruction` scenario, which also checks that the memory is released.

`getComputedStyle()` is that of the app shell's window too, and never calls back. In Firefox, `document.timeline` and the timelines that `new DocumentTimeline()` makes are timelines of the app shell's document, because Firefox doesn't advance the timeline of a hidden iframe. They count from when the iframe was created, like the iframe's own timeline and the time stamps of the fragment's animation frames. The first test of the `reframed-computed-style-and-timeline` scenario compares that clock, and the animations on it, with the fragment's page on its own. The animations that the fragment constructs on these timelines are objects of the fragment's realm, and the browser ends them with the iframe: they fire no events afterwards, and they don't keep the realm in memory. The other two tests of the scenario guard against a leak there. They don't tell this design from another one: in Firefox they also pass for an animation on the app shell's own `document.timeline`.

A development build logs the shadow root of each fragment, and the browser's console keeps it in memory. So look for memory leaks with a production build, or clear the console first.

### The DOM that a fragment leaves behind

The DOM of a fragment outlives its iframe. A `<web-fragment>` that has left the document lets go of that DOM, but code can still refer to its nodes, and the app shell can remove the hidden iframe itself. Code that still refers to the nodes can then insert a script into them: the app shell's code, or the fragment's own, because WebKit still calls the event listeners of a destroyed fragment. The fragment has no realm anymore, so the browser would run the script in the host realm, with the app shell's window and document.

Such a script must not run at all. `reframedDomInsertion()` marks the scripts in what is inserted as [already started](#neutralizing-a-script), so they don't run either when the nodes get into the document again. An insertion into a fragment that runs costs the same as before:

- A fragment that was destroyed before it was ready never got a document. `getFragmentInsertion()` looks at its iframe then, which no longer has one either, and `reframedDomInsertion()` only marks the scripts. Reading the iframe's document on every insertion instead, to tell every destroyed fragment, made 50,000 insertions take about 9 ms instead of 6.5 ms in Chromium.
- A fragment that was destroyed later keeps its document, which has no window anymore. Nothing looks at that: an insertion is handled as in a fragment that runs, so the script is marked, and its copy goes to that document, where nothing runs it.

Code in an event handler attribute doesn't run either. `FragmentDocument.compileEventHandler()` compiles nothing for a document without a window, so an element that is inserted there gets no handler. Without that check, the Trusted Types policy of a window that left its iframe throws in WebKit, and the browser runs the code of the attribute in the host realm. This needs the capture listeners of a fragment that got ready. In what a fragment left behind that was destroyed before that, only code of the app shell can have inserted an element, and its handler attributes run in the host realm.

The nodes also keep the fragment's document as their `ownerDocument`. With the app shell's document, a script that code of the fragment inserts into `ownerDocument.head` would run in the host realm.

A pierced fragment is moved into its `<web-fragment>` once it's ready. If the element has left the document by then, it has removed the fragment from the document, which destroys it like any other, so that nothing of it runs on. An app can also replace the element with another one before the fragment is ready: the fragment belongs to the last element that asked for it, and an element that leaves doesn't destroy a fragment that another one waits for. The app can insert the new element before it removes the old one, and then the new one asks for the fragment only after its duplicate check, which is a timer. So the element that left destroys a fragment that still waits in a timer of its own, a task later, and not in the microtask in which it lets go of a fragment that it contains. An element that was moved into another document doesn't wait: it's still connected, so the fragment would be moved over there as soon as it's ready.

The `fragment-lifetime` scenario removes, inserts and moves elements, also in random order, into another document, and while the HTML streams. The `destroyed-fragment-scripts` scenario inserts scripts and elements with handler attributes in each of these states, and `piercing` removes and replaces the element before the fragment is ready.

## Differences between browsers

The code has workarounds for these. Remove them when the browsers have changed.

| Browser          | Behavior                                                                                                          | Where                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| All              | A document that is opened by code of another one gets the URL of that one                                         | `FragmentDocument.open()`                        |
| All              | A parser-blocking script that is loaded already runs within `document.write()`, before its `load` event           | `WrittenScript`                                  |
| WebKit           | Scans written HTML for preloads as soon as the parser waits, and could load a script twice                        | two calls of `#write()` in `runParserScript()`   |
| WebKit           | Async scripts wait until the page is painted, which never happens in a hidden iframe                              | `copy.removeAttribute('async')`                  |
| WebKit           | Garbage-collects the functions of a Trusted Types policy once their iframe is gone                                | `HtmlInput` stops when the fragment is destroyed |
| WebKit           | Loads an image as soon as it has a url, before it's in its `<picture>` or has its other attributes                | `importWithoutLoading()`, `preloadImage()`       |
| Firefox          | Chooses the file of an image for the wrong screen density if it's created in a document without a window          | `importWithoutLoading()` imports it              |
| Firefox          | Its parser isn't running during the `load` event of a script, only during that of an iframe                       | `#closeInParserTask()`                           |
| Firefox          | Cancels prefetches when any document starts to load, such as the iframe above                                     | `insertCopy()`                                   |
| WebKit           | Can render between any two tasks, even if nothing is visible yet                                                  | `endOfMicrotasks()`                              |
| Firefox, WebKit  | `pageshow` isn't fired for a document that was opened by a script                                                 | `#start()`                                       |
| Chromium, WebKit | `readyState` is `complete` too early if the parser is closed while it's idle                                      | `#closeInThisTask()`                             |
| All              | `readyState` after `window.stop()` differs: `complete` in Chromium, `interactive` in Firefox, `loading` in WebKit | `#markParsed()`                                  |
| Firefox          | Ignores whitespace around `type="module"`, unlike [the specification](https://github.com/whatwg/html/pull/13031)  | `canRun()`                                       |
| Firefox          | Computes no styles through the window of a hidden iframe: every computed style is empty                           | `iframeWindow.getComputedStyle`                  |
| Firefox          | Doesn't advance the timelines of the document of a hidden iframe, so an animation on one never starts             | `isRendered()`                                   |

## What it costs

Measured in December 2026 on an Apple M4 Pro, for a pierced fragment. "Before" is the first implementation, which [scheduled scripts in JavaScript](#approaches-that-we-tried-or-rejected). All times are medians in ms.

Until four real apps are interactive, in Chromium, and the CPU time that this takes on the main thread:

| App            | On its own | Before | Now  | CPU before | CPU now |
| -------------- | ---------- | ------ | ---- | ---------- | ------- |
| React table    | 44.0       | 60.7   | 61.9 | 44.4       | 46.7    |
| React Router 7 | 37.6       | 53.2   | 57.1 | 39.5       | 43.8    |
| Qwik 2         | 31.0       | 50.0   | 53.4 | 32.5       | 36.8    |
| Angular 21     | 31.5       | 48.7   | 53.5 | 40.1       | 43.9    |

The differences between before and now are accurate to about 2 to 3 ms for the times until interactive. For the CPU times it's less than 1 ms.

Until the `load` event of small pages that do one thing often:

| Page                                       | Chromium      | Firefox   | WebKit    |
| ------------------------------------------ | ------------- | --------- | --------- |
| One inline script                          | 21.1 → 22.7   | 23 → 26   | 17 → 19   |
| 28 scripts of all kinds                    | 37.0 → 42.4   | 42 → 45   | 39 → 44   |
| 5,000 table rows                           | 140.3 → 146.3 | 123 → 139 | 189 → 201 |
| 300 inline scripts                         | 51.3 → 55.3   | 52 → 61   | 47 → 60   |
| 1,000 elements with an `onclick` attribute | 26.5 → 33.8   | 27 → 43   | 35 → 43   |
| 1,000 scripts that code inserts            | 27.9 → 31.9   | 32 → 36   | 24 → 28   |

Once a fragment has loaded, its code runs as fast as before, because the browser runs it. Two things are on hot paths:

- **Inserting elements:** the patched insertion methods look for scripts in what is inserted. 50,000 insertions take as long as before.
- **Events:** the capture listener for [handler attributes](#event-handler-attributes-and-javascript-urls) runs for each event of the types that have a handler attribute, such as `click`, and takes 0.6 µs. Events that don't reach the fragment's DOM, such as those of the window, aren't affected.

Each fragment uses 0.3 to 0.4 MB more memory than before, and the library is 28 KB instead of 14 KB (minified, with gzip).

## What doesn't work

[The known gaps](./SCRIPT-EXECUTION-COVERAGE.md#known-gaps) have the complete list, with the reason and what it would take. The main limits of the design:

- **The browser parses a pierced fragment without waiting for its scripts.** They wait until the library starts, which is usually when the whole page has arrived, they see later elements, and handler attributes of images that load early run in the host realm.
- **The elements belong to the main document.** Custom elements in the HTML aren't upgraded, `window.someId` doesn't find elements, and assigning `innerHTML` follows the Trusted Types policies of the app shell.
- **The fragment's window is an iframe.** `window.top` and `window.parent` are the app shell's window.
- **The response headers of the fragment's page don't reach its realm.** A nonce that changes with each response isn't possible.
- **The elements are moved or copied after the browser has parsed them.** What only a parser can do gets lost. If a `<form>` is misnested, as in `<table><form><tr>...</tr></form></table>`, then the parser connects it with the fields that aren't inside of it, and moving or copying them ends that. The `form` attribute works for such fields. Other cases are rare: if a script removes the element that it's in, and misnested tags let the parser insert it again, then the scripts in it still don't run. And what comes after more than 512 nested elements isn't always in the right place in a fetched fragment.

A fragment isn't a security boundary: its code can always reach the host realm.

## Approaches that we tried or rejected

- **Scheduling scripts in JavaScript.** The first implementation cloned each script into the iframe and kept lists of deferred and blocking scripts. Each bug that we fixed uncovered the next one: of 725 test pages, 283 did the same as without Web Fragments, and 134 ran code in the host realm.
- **[writable-dom](https://github.com/marko-js/writable-dom) to stream HTML.** It inserts whole chunks, so scripts see what follows them. It also doesn't copy the content of `<template>` elements, and `document.write()` needs control over the input.
- **Marking scripts when they are created, or remembering which realm created them.** It needs more patches in the host realm, and misses scripts that come from templates, ranges and other documents. Checking at the time of the insertion is enough.
- **`type="inert"` for scripts in the DOM.** It's visible to the fragment's code, and frameworks report it as a hydration error. It's still what the gateway does to the HTML of pierced fragments, until the library starts.
- **Patching `setAttribute()` for handler attributes.** It would slow down all code of the page, including the app shell's.
- **Closing the parser from our code.** Microtasks run too late, see [The end of the HTML](#the-end-of-the-html).
- **A flag around the library's own move, and `connectedMoveCallback()`.** `<web-fragment-host>` used to ignore the one `disconnectedCallback()` of its move into `<web-fragment>`. That left out the moves of the app shell, which destroyed the fragment and left its DOM in the page. And Firefox calls `disconnectedCallback()` of a custom element in the shadow tree of an element that `moveBefore()` moves, although it has a `connectedMoveCallback()`. Looking a microtask later covers every move in all three browsers, see [Removing a fragment](#removing-a-fragment).
- **A new task after each inline script.** A page with 300 inline scripts took 62 instead of 43 ms to load in WebKit, see [Between two inline scripts](#between-two-inline-scripts).

## How to change it

1. Find the way in [the coverage table](./SCRIPT-EXECUTION-COVERAGE.md), or add a case to [the tests](../../../test/playground/script-execution/README.md). The case is a page that logs what it does. Check that the log is right without Web Fragments first, in all three browsers.
2. Look for a way to let the browser do it. Try it out in all browsers, as they often differ in `document.open()`, realms and microtasks.
3. Run all cases in both modes. A change of the order in one place often shows up somewhere else.
4. Measure it if it's on a path that runs for each insertion, event or script.
5. Update the known gaps and this document, and generate the coverage table (`pnpm generate:coverage` in `test/playground`).

**Keeping up with the web.** New ways to insert or run scripts appear in the [HTML](https://html.spec.whatwg.org/) and [DOM](https://dom.spec.whatwg.org/) specifications every year. Look at [prepare the script element](https://html.spec.whatwg.org/multipage/scripting.html#prepare-the-script-element) and what refers to it. Known gaps can disappear by themselves with a new version of a browser: run the tests with `KNOWN_GAPS=true` after an update of Playwright, and it reports the gaps that work now.

## Design log

The newest entry comes first. Add one when the design changes.

### 2026-12: Nested iframes of a pierced fragment wait for the scripts above them ([#543](https://github.com/web-fragments/web-fragments/pull/543))

They loaded while the browser parsed the page, before any script of the fragment ran, so the scripts missed their first messages. Now the gateway holds them back, see [Nested iframes](#nested-iframes). Loading them in order, but without the `load` event waiting for them, was tried first. That broke eight web-platform-tests.

### 2026-12: Elements wait for a pierced fragment that is on its way ([#548](https://github.com/web-fragments/web-fragments/issues/548))

If the library started before the pierced fragment had arrived, the elements fetched the fragment again, and the pierced copy was lost or ran next to the fetched one. Now the gateway announces the fragment at the start of the page, and the elements wait for it, see [HTML that arrives late](#html-that-arrives-late).

### 2026-12: Scripts of a pierced fragment run as they arrive ([#535](https://github.com/web-fragments/web-fragments/issues/535))

The scripts of a pierced fragment were collected once, when the fragment started. If its HTML was still arriving, the scripts that came later stayed inert for good. Now `PiercedHtml` watches the HTML until the gateway's `<wf-end>`, see [HTML that arrives late](#html-that-arrives-late).

### 2026-12: The iframe's HTML parser schedules the scripts ([#467](https://github.com/web-fragments/web-fragments/pull/467))

Before, `reframed` cloned each script into the iframe and kept its own lists of blocking, deferred and async scripts. Each bug that we fixed there uncovered another one, so now the browser does the scheduling. [Approaches that we tried or rejected](#approaches-that-we-tried-or-rejected) has the alternatives.

## Credits

Jeff ([@Jefftopia](https://github.com/Jefftopia)) proposed the rule that a script in a fragment's DOM must never be able to start in the host realm, whatever put it there, in [discussion 370](https://github.com/web-fragments/web-fragments/discussions/370). [The invariant](#principles) above comes from that proposal, and the rules for inserted scripts from its discussion.
