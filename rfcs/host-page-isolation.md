# RFC: Host-page isolation — confining all interception to the fragment boundary

- Status: draft
- Branch: `host-page-isolation-rfc`
- Related: the Qwik `pushState` workaround in `main-patches.ts` (`monkeyPatchHistoryAPI`), #250
- Prior art: [Braid](https://github.com/braidjs/braid) implements this design (stamping, born-inert scripts, a
  navigation bus) without touching the host's globals. Edge cases found there are folded in below and marked
  _(found in Braid)_.

## 1. Problem

Adopting Web Fragments today rewrites the host page's DOM and History prototypes. `main-patches.ts`
mutates, for the lifetime of the page:

| Global mutated                                                                                       | Purpose                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Node.prototype.appendChild` / `insertBefore` / `replaceChild`                                       | Detect scripts/preload-links entering a fragment's DOM; neutralize + execute in the fragment's JS context |
| `Element.prototype.append` / `prepend` / `replaceChildren` / `replaceWith` / `insertAdjacentElement` | Same, for the multi-argument insertion methods                                                            |
| `Node.prototype.ownerDocument` (getter)                                                              | Make fragment nodes report the fragment's virtualized document                                            |
| `Node.prototype.getRootNode`                                                                         | Make fragment nodes report the fragment's document as their root                                          |
| `window.history.pushState` / `replaceState` / `back` / `forward` / `go`                              | Broadcast host navigations to bound fragments (`reframed:navigate`)                                       |

This has three costs, none of which are borne by the fragment — they are borne by the **host**:

1. **Correctness risk for every script on the page.** The host framework, analytics, and third-party
   widgets all run on modified prototypes. We already carry one interop scar: the no-op `pushState`
   setter needed to keep QwikCity from crashing when it tries to monkey-patch history itself. Every
   future collision of this kind is discovered in production by someone else's code.
2. **Host-wide overhead.** Every DOM insertion anywhere on the page — including pages and routes that
   render zero fragments — pays a `getRootNode()` walk to answer "is this inside a fragment?".
   `script-execution.ts` itself carries the comment "we potentially need to run this check
   millions/billions of times".
3. **Adoption friction.** For the enterprise incremental-migration audience, "the library rewrites
   your page's DOM prototypes" is a security/stability review red flag, independent of whether it has
   ever misbehaved.

The window/document patches applied _inside_ the hidden iframe are not a problem — that realm is
wholly owned by the fragment. The problem is exclusively the mutations of the **main** realm.

## 2. Why the globals exist (the real constraint)

Fragment JS executes in the iframe realm, but the fragment's DOM nodes belong to the **main** realm.
When fragment code calls `element.appendChild(script)`, the `appendChild` it invokes resolves through
the _main_ realm's `Node.prototype` — so today the main prototype is the only place we intercept it.
Any replacement design must intercept operations **on main-realm nodes** without touching main-realm
prototypes.

A second, less obvious dependency: the client-side streaming path (`reframeWithFetch` →
`WritableDOMStream`) receives _live_ fragment HTML (scripts are only pre-neutralized by the gateway on
the pierced SSR path). Streamed scripts are neutralized and rerouted **by the global insertion
patches** as writable-dom inserts them. Removing the globals therefore requires a replacement for the
streaming path too, not just for runtime insertions.

## 3. Goals / non-goals

Goals:

- **G1 — Host purity:** after `initializeWebFragments()` and any number of fragments mounted and
  destroyed, every main-realm global and prototype is `===` its pristine value. Zero overhead on DOM
  operations outside fragment DOM.
- **G2 — Behavior parity** for fragment code, verified by the existing playground e2e suites in
  Chromium, Firefox, and WebKit.
- **G3 — Incremental rollout:** legacy behavior remains available behind a flag until parity is
  proven; strict mode becomes the default in a minor release; the globals are deleted before 1.0.

Non-goals:

- Building a full cross-realm membrane. Host code reaching into a fragment's shadow DOM and mutating
  it remains best-effort (it already is today).
- Security sandboxing (#257). This RFC is about _not touching the host_, not about containing a
  hostile fragment.

## 4. Design overview

Three mechanisms replace the five global patches. The unifying idea is the same one used by the
document proxy facade (see the `document-proxy-facade` branch): **splice behavior into the prototype
chain of objects that belong to the fragment, at the fragment boundary — never into shared
prototypes.**

```
                    main realm (untouched prototypes)
   ┌────────────────────────────────────────────────────────────┐
   │  host app, analytics, 3rd-party scripts                    │
   │                                                            │
   │   <web-fragment-host>                                      │
   │    #shadow-root  ←── (B) boundary observer (safety net)    │
   │      <wf-document>  ←── (A) stamped nodes (sync intercept) │
   │        …fragment DOM, every node stamped…                  │
   │                                                            │
   └────────────────────────────────────────────────────────────┘
        (C) host-navigation adapters — no history patch
```

- **(A) Boundary stamping.** Every node inside a fragment's DOM gets a per-fragment spliced prototype
  that overrides the insertion methods plus `ownerDocument`, `getRootNode`, `cloneNode`, `innerHTML`,
  and `insertAdjacentHTML`. Stamping is applied synchronously at every point where nodes enter the
  fragment world, and stamped entry points propagate the stamp to whatever they create or insert.
- **(B) Born-inert scripts + boundary observer.** Every script the fragment can obtain is inert from
  birth, so a script that reaches the DOM through an unstamped path _cannot_ execute in the main
  realm. A `MutationObserver` scoped to the fragment's shadow root activates inert scripts (in the
  iframe realm) that slipped past synchronous interception, and doubles as the debug diagnostic
  channel.
- **(C) Host-navigation adapters.** Bound fragments keep their existing iframe-side `history` proxy
  (already fragment-scoped). Detection of _host-initiated_ navigations moves from patching
  `window.history` to a tiered adapter: Navigation API where available, an explicit host-router
  integration hook, and an opt-in fallback. The Qwik workaround disappears with the patch.

The load-bearing property of this design is the **two-tier split between correctness and latency**:

- _Correctness_ (a fragment script must never execute in the main realm) is guaranteed by
  born-inertness alone — it holds even when interception is bypassed entirely.
- _Latency_ (scripts should activate synchronously, matching today's semantics) is provided by
  stamping on the hot paths, with the observer as an asynchronous (microtask-delayed) fallback for
  cold paths.

This means every hole in stamping coverage degrades to "activation happens a microtask later", never
to "script ran in the wrong realm".

## 5. Mechanism details

### 5.1 (A) Boundary stamping

For each fragment, lazily build one spliced prototype per element class encountered:

```ts
stampedProto(HTMLDivElement.prototype) = Object.create(HTMLDivElement.prototype, fragmentBoundaryOverrides);
Object.setPrototypeOf(node, stampedProto(Object.getPrototypeOf(node)));
```

Properties of this approach:

- `instanceof` and all untouched members keep working (the native prototype remains in the chain).
- One `setPrototypeOf` per node instead of ~14 own-property definitions; method identity is shared
  across same-class nodes in the same fragment (`divA.appendChild === divB.appendChild`).
- No own-property pollution visible to `getOwnPropertyNames`/`hasOwnProperty`.
- Un-stamping (fragment destruction, portaling out) is a single prototype restore.
- Uses only ES2015 `Object.create`/`setPrototypeOf` — supported everywhere the library already runs.
- Fallback: if per-node `setPrototypeOf` shows pathological deopts in a target engine (§9), the same
  installer interface can stamp own properties instead; the choice is an implementation detail behind
  `stampNode(node)`.

The override set and what each does:

| Override                                                                                                                      | Behavior                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `appendChild`, `insertBefore`, `replaceChild`, `append`, `prepend`, `replaceChildren`, `replaceWith`, `insertAdjacentElement` | Current `reframedDomInsertion` logic (neutralize scripts → insert → activate in iframe realm), **plus** recursively stamp the inserted subtree |
| `innerHTML` (set), `insertAdjacentHTML`, `outerHTML` (set)                                                                    | Call native setter, then synchronously stamp the newly parsed descendants, and record parsed scripts as already started (§5.2)                 |
| `cloneNode`                                                                                                                   | Call native, stamp the clone subtree synchronously, and carry each script's provenance to its clone (§5.2)                                     |
| `ownerDocument` (getter)                                                                                                      | Return the fragment's virtualized document                                                                                                     |
| `getRootNode`                                                                                                                 | Return the fragment's virtualized document (current `main-patches` semantics)                                                                  |

Every override delegates to **whatever the node's own prototype chain provides above the stamp, read at call time**,
not to a captured native. Custom elements may override insertion methods on their own class: Stencil's scoped
components override `appendChild`/`insertBefore` to move children into an inner slot. Calling the native directly
skipped that override, so children landed on the host and a later Angular `insertBefore` with the relocated reference
threw `NotFoundError` _(found in Braid)_. Only when the method found above the stamp is the platform's own does the
override call the native captured at startup, so host-page patches by third parties still don't apply inside
fragments.

Stamping entry points (all synchronous):

1. **Fragment creation:** the shadow root instance itself (own-property stamp — `ShadowRoot` has no
   per-fragment prototype concern), `<wf-document>`, and the initial pierced DOM (one tree walk).
2. **Streaming:** nodes inserted by writable-dom arrive through the stamped `<wf-document>`/descendant
   insertion methods, which stamp recursively — the streamed tree is stamped as it grows. (§5.3)
3. **The document facade:** `createElement`, `createElementNS`, `importNode`, `createDocumentFragment`
   etc. stamp what they return. Nodes created by fragment code are stamped _before_ fragment code can
   touch them.
4. **Propagation:** stamped `cloneNode`/`innerHTML`/insertion methods stamp everything they
   create or admit, so the stamped set is closed under the operations fragment code can perform on it.

Coverage analysis — how main-realm nodes can enter fragment code's hands:

| Vector                                                              | Covered by                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `document.createElement/NS`, `createDocumentFragment`, `importNode` | facade stamps at creation (3)                                                           |
| `cloneNode` of a stamped node (incl. `template.content` cloning)    | stamped `cloneNode` (4)                                                                 |
| `innerHTML` / `insertAdjacentHTML` parsing                          | stamped setter walk (4); parsed scripts inert by spec                                   |
| initial SSR/pierced DOM, streamed DOM                               | (1) and (2)                                                                             |
| DOM query results                                                   | already-stamped nodes (queries don't create nodes)                                      |
| host-created node handed to fragment code                           | **not stamped** — insertion still safe via born-inertness + observer (§5.2); dev-warned |

Edge cases the stamping installer must handle _(all found in Braid)_:

- **A node moved between fragments.** A node moved from fragment A to B and back to A recursed forever between the two
  boundaries' wrappers, each delegating to the other's stamp. Delegation must read below the lowest stamp of _any_
  boundary and never land on a boundary wrapper.
- **Custom element upgrades replace the prototype.** An element stamped before its definition loses its stamp when
  it upgrades. A node counts as stamped only while its prototype is a stamped one, and elements stamped before their
  definition are restamped when it arrives.
- **Definition waiters must not leak.** Waiting for definitions per fragment kept torn-down fragments alive through
  never-defined dashed tags (every Angular component host is one). Waiters are page-wide and hold boundaries only
  through their elements, which are held weakly.
- **Nodes leaving the fragment.** Nodes a component override places in host DOM are not stamped, and an element that
  left the fragment is not restamped when its definition arrives.
- **Membership checks use the native `getRootNode`.** A stamped node's own `getRootNode` answers with the fragment's
  virtual document, so the boundary's own checks must call the native captured at startup.

### 5.2 (B) Born-inert scripts + boundary observer

**Born-inert:** the facade's `createElement('script')` (and `createElementNS`, `importNode`) returns
the script pre-neutralized and registers it for activation. Scripts arriving via the stream or piercing are neutralized
by writable-dom/the gateway. Consequence: **no script reachable by fragment code can execute in the main realm**,
regardless of how it is inserted.

**Decide what runs by provenance, not by markers** _(found in Braid)_. A first design activated every
`script[type=inert]` that reached the fragment's DOM. That ran code that would never run natively:

- a `<script type="inert">` the fragment _wrote_ (for example user data it rendered) was activated;
- a script parsed by `innerHTML` or `insertAdjacentHTML` ran in the iframe realm when the fragment later moved its
  container. Parsed scripts are already started per spec and must stay that way;
- clones made through `Range`, `DocumentFragment` copies, template contents and `outerHTML` slipped past per-sink
  marking.

So a script runs in the iframe realm only if (a) the fragment's own document created it (born inert), (b) the
gateway or stream neutralized it (marked when the boundary is made, template contents included), or (c) it is a clone
of one of those made through the boundary and not yet run. Provenance carries through `cloneNode` and through the
iframe document's `importNode`, which is how most libraries instantiate templates. Every other script stays
neutralized after insertion, whatever path it took, and data blocks keep their type. Script types are classified as
the HTML spec does: trimmed, ASCII case-insensitive, and the full list of JavaScript MIME types, so
`type="application/javascript"` still runs.

**Mark host copies started, rather than shadowing their type** _(found in Braid)_. After a script's copy runs in the
iframe realm, the copy left in the fragment's DOM must never run in the host. Restoring its live type looks harmless,
but the browser never marked that element started, so when the _host_ later moves the fragment (a keyed reorder, a
portal, drag and drop) it runs every such script again, natively, in the host window. Keeping host copies
`type="inert"` behind a shadowed `type` getter leaks too: attribute copies inherit the marker, `Attr.value`,
`toggleAttribute` and `setAttributeNS` bypass the shadow, and type selectors stop matching. The fix uses the
platform: before a script reaches the fragment's DOM, connect it once to a document with no browsing context
(`document.implementation.createHTMLDocument()`) under an executable type. The browser prepares it there, sets its
_already started_ flag, and stops because scripting is disabled. The flag survives the move into the host, and its
real attributes can then be restored. SVG `<script>` elements get the same treatment.

**Activation:** stamped insertion methods activate inert scripts synchronously (today's semantics).
The per-fragment `MutationObserver` (`subtree: true` on the shadow root) is the safety net:

- activates inert scripts (and inert preload links) that were inserted through unstamped paths —
  e.g. host code, or a framework that captured `Node.prototype.appendChild` before stamping and calls
  it uncurried (`nativeAppend.call(el, script)`); activation is then delayed by one microtask;
- stamps subtrees that entered unstamped (closing the stamp set behind such bypasses);
- in debug mode, logs a diagnostic naming the bypass (same philosophy as the document facade's
  unaudited-member warnings): _"a node entered fragment X's DOM through an unstamped path"_ — turning
  silent semantic drift into an actionable report.

Semantics delta vs. today: an inline script inserted through an _unstamped_ path used to execute
synchronously during insertion (courtesy of the global patch) and now executes a microtask later. On
stamped paths — which include every path fragment code normally exercises — semantics are unchanged.
The dev diagnostic tells us empirically which apps hit the cold path, before the default flips.

### 5.3 writable-dom integration

writable-dom (already maintained as a `web-fragments/writable-dom` fork) creates elements via the
target's `ownerDocument` and inserts them incrementally into the connected target. With a stamped
`<wf-document>` as the sink, insertions flow through stamped methods and the growing tree stays
stamped. Two audit items on the fork:

1. Confirm every insertion goes through a method on the (stamped) parent rather than a captured
   native (if not: add an explicit `onNodeInserted` hook to the fork — it is our fork precisely so
   the sink can cooperate with the boundary).
2. Script handling: writable-dom already defers/neutralizes scripts for its own streaming purposes;
   align it with born-inertness so streamed scripts are activated by the same single code path as
   runtime scripts.

### 5.4 (C) Host navigation without patching `window.history`

What the global patch actually provides: _bound fragments need to know when the host app navigates_
(host router `pushState`/`replaceState`), because `popstate` alone only covers back/forward.

Replacement, following platform precedent first:

1. **Navigation API (the primary path, no API surface):** `window.navigation` fires `navigate` and
   `currententrychange` for same-document `pushState`/`replaceState`, so it observes every host router without
   mutation and without host cooperation. Feature-detected at fragment init. Where it is available, hosts need no
   integration at all.
2. **`popstate` (always on):** back/forward is covered natively in every engine; bound fragments already resync
   location on it.
3. **`onHostNavigation` (fallback):** `initializeWebFragments({ onHostNavigation: (notify) => … })`, wired to the host
   router's existing after-navigate hook, only for engines without the Navigation API. It's a hint, not a contract:
   the bus de-duplicates by URL, so a host that wires it on an engine that also has the Navigation API is harmless.
   Wire an _after_-navigation hook only. Routers report navigation in phases and the early ones fire before the URL
   changes (Angular's `NavigationStart`), so a fragment told then lags one navigation behind the host _(found in
   Braid)_. De-duplicating on the URL rather than on time also defends against this.
4. **Legacy patch (opt-in):** `hostIsolation: 'legacy'` keeps today's global history patch for hosts
   that cannot integrate; carries the Qwik workaround with it. Deleted at 1.0.

Bound fragments' _outbound_ navigation (fragment calls `history.pushState`) already goes through the
iframe-side `history` proxy — fragment-scoped, unchanged. The `reframed:navigate` CustomEvent channel
is replaced by a library-internal emitter (no more meaningful host-visible events on `window`).

`SyntheticPopStateEvent` re-dispatch on the main window (used today so _other_ fragments observe a
fragment's navigation) moves to the same internal emitter: fragment→fragment notification never
needed the host's prototypes.

## 6. Modes and rollout

```ts
initializeWebFragments({
	// 'strict'  = no main-realm globals touched (target default)
	// 'legacy'  = current behavior (global patches)
	hostIsolation?: 'strict' | 'legacy',
	onHostNavigation?: (notify: () => void) => void,
});
```

- Phase A (minor release): `strict` ships, default `legacy`. Boundary diagnostics are reported in both modes when
  `initializeWebFragments({ debug: true })` is set (the runtime flag added with the document facade). The playground
  runs strict on Chromium in both piercing modes (§10).
- Phase B (next minor): default flips to `strict` after the playground matrix and at least one
  production adopter run clean. Flipping the default is a breaking change and needs maintainer approval; it ships
  with the migration steps in §6.1.
- Phase C (pre-1.0): `legacy` and `main-patches.ts` are deleted. #250 (double-init errors) becomes
  moot: `initializeWebFragments` no longer has global side effects to guard.

### 6.1 Migration and deprecation

The default flips only after a deprecation period of at least one minor release:

1. **Phase A:** strict is opt-in. Nothing changes for existing apps.
2. **Deprecation release (before the flip):** apps that don't pass `hostIsolation` get a one-time console warning
   saying that the default will change, and linking the steps below. Passing `hostIsolation` explicitly, either value,
   silences it.
3. **Phase B:** strict becomes the default. `legacy` still works and logs a one-time deprecation warning.
4. **Phase C (pre-1.0):** `legacy` is removed.

What an app does to upgrade:

- Most apps: nothing. Hosts on engines with the Navigation API need no wiring, and fragment behavior is covered by the
  parity matrix.
- Apps that support engines without the Navigation API and have bound fragments: wire `onHostNavigation` to the
  router's after-navigation hook (Angular `NavigationEnd`, React Router's location change, and so on).
- Apps that relied on the global patches themselves (host code reading `ownerDocument` or `getRootNode` of fragment
  nodes, or listening to `reframed:navigate`): the boundary's dev diagnostics name these during the deprecation
  release. Until they are fixed, pin `hostIsolation: 'legacy'`:

  ```ts
  // before (legacy is the implicit default)
  initializeWebFragments();
  // after, keeping today's behavior while you migrate
  initializeWebFragments({ hostIsolation: 'legacy' });
  ```

**Host-purity acceptance test** (the contract, enforced in CI): a playground spec snapshots
`Node.prototype`/`Element.prototype`/`History.prototype`/`window.history` descriptors from a pristine
same-origin iframe, mounts/destroys multiple fragments in strict mode, and asserts every descriptor
and function identity on the main realm still matches the pristine snapshot — plus a behavioral
probe: a host-inserted inline script outside fragments executes with zero library code on the stack
(no wrapper frames), and host `getRootNode`/`ownerDocument` return native values for host nodes.

## 7. Performance analysis

| Surface                                     | Today                                                      | Strict mode                                                              |
| ------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------ |
| Host DOM insertions (no fragments involved) | `getRootNode` walk + wrapper on every insertion, page-wide | **zero** — native fast path                                              |
| Host property reads (`ownerDocument`)       | patched getter, page-wide                                  | **zero**                                                                 |
| Fragment DOM insertions                     | wrapper + walk                                             | wrapper via stamped proto (no walk — membership is intrinsic)            |
| Fragment node creation                      | native                                                     | + one `setPrototypeOf` per node (amortized in creation/streaming)        |
| Fragment memory                             | —                                                          | one spliced proto per (fragment × element class); nodes share them       |
| Observer                                    | —                                                          | one `MutationObserver` per fragment; records only for fragment mutations |

Measured with a micro-benchmark (building a 20,000-node fragment tree with a stamped prototype per element class, then
reading properties on every node five times), stamping was within run-to-run noise in Chromium, Firefox and WebKit:
build 5.5 vs 6.9 ms native in Chromium, 10.0 vs 10.4 ms in Firefox, 10.8 vs 11.6 ms in WebKit, with the stamped runs
measured second. Per-node `setPrototypeOf` showed no lasting deopt on later property reads. Stamping is a single
prototype write per node and shares one spliced prototype per (fragment × element class).

The stamping cost scales with _fragment_ DOM size and is paid by the party that benefits. Benchmark
gates before flipping the default: streaming throughput of a large fragment (writable-dom insertion
rate with stamping on/off) and a hydration-heavy fragment (React playground app), each within an
agreed budget (target: <5% regression fragment-side, hard 0% host-side by construction).

## 8. Interaction with the document proxy facade

This RFC assumes the `document-proxy-facade` branch as its substrate: born-inert creation and
creation-time stamping hook into the facade's `virtualized` overrides (`createElement`, `importNode`,
…), and `ownerDocument`/`getRootNode` stamping completes, from the node side, the same illusion the
facade provides from the document side. Sequencing: land the facade first; this work extends
`document-overrides.ts` rather than re-patching. (It can be rebased onto `main` without the facade —
the hooks then attach to the existing `defineProperties` patches — but the facade's classification
and diagnostics infrastructure is where this design's dev-warnings belong.)

## 9. Risks and open questions

1. **Per-node `setPrototypeOf` engine behavior.** Historically flagged as a deopt; modern engines
   tolerate it far better, and the objects affected are fragment-only. Mitigation: benchmark early
   (Phase 0); the stamping installer abstracts the strategy so own-property stamping is a drop-in
   fallback. Worst case, hybrid: proto-swap for elements, own-props for text/comment nodes (which
   don't need most overrides).
2. **Uncurried natives** (`const ap = Node.prototype.appendChild; ap.call(fragEl, …)`). Bypasses
   stamping; correctness held by born-inertness; activation degrades to microtask latency; dev
   diagnostic reports it. Accepted residual.
3. **Synchronous-inline-script expectations on unstamped paths.** Quantified via diagnostics during
   Phase A before the default flips (§5.2). Accepted residual with escape hatch (`legacy`).
4. **Navigation API coverage.** Treated strictly as an enhancement tier; the adapter is the
   documented contract. No behavior depends on Navigation API availability.
5. **Portaling** (`portalHost`, `moveBefore`): stamped prototypes travel with the nodes (prototype is
   per-node state), so piercing adoption keeps stamps; verify `moveBefore` path in the matrix suite.
6. **Text/comment nodes** don't need insertion overrides but do need `ownerDocument`/`getRootNode`
   virtualization for parity — measure whether stamping them is worth it or whether facade-side
   answers suffice (today's global getter covers them; parity call to be made with a playground spec).
7. **Third-party code inside the fragment** that mutates fragment DOM via its own captured natives —
   same as (2), same safety net.

## 10. Test plan

- **New playground apps:** `runtime-script-insertion` (inline-sync expectation, `src` scripts, nested
  subtrees, `template.content` clone-and-insert, `innerHTML` + facade-created script); `stamping`
  (propagation through cloneNode/innerHTML/insertAdjacentHTML, un-stamp on destroy);
  `host-purity` (§6); `navigation-adapters` (adapter, popstate, Navigation-API-mocked).
- **Matrix:** until strict becomes the default, strict runs on Chromium only, in both piercing modes, so CI cost
  grows by a third rather than doubling. The full `PIERCING={true,false}` × `HOST_ISOLATION={strict,legacy}` ×
  {Chromium, Firefox, WebKit} matrix runs before the default flips.
- **Script provenance:** forged `type="inert"` scripts, parsed scripts in a moved container, `Range`-copied and
  template-instantiated scripts, data blocks flipped to JavaScript, and a host move of the fragment after its scripts
  ran: none may run, while the fragment's own `createElement` scripts and gateway scripts do.
- **Unit:** stamping installer (proto identity sharing, un-stamp restore, override completeness
  cross-checked against the classification file, same pattern as the facade spec).
- **Benchmarks (Phase 0 + gate):** streaming insert rate, hydration time, host-insertion overhead
  (must be exactly zero — assert no wrapper frames via `Error.stack` probe in the purity spec).

## 11. Phased implementation

| Phase | Deliverable                                                                                                                                                       | Size (rough) |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 0     | Characterization tests for every current global-patch dependency (esp. streaming path); `setPrototypeOf` benchmark; writable-dom fork audit                       | S            |
| 1     | Stamping installer + shadow-root observer + born-inert creation in the facade; dev diagnostics; everything **behind `hostIsolation: 'strict'`, default `legacy`** | M            |
| 2     | Migrate script/preload activation off global insertion patches; writable-dom alignment; `runtime-script-insertion` + `stamping` suites green in strict            | M–L          |
| 3     | `ownerDocument`/`getRootNode` via stamping; text/comment-node parity decision (§9.6)                                                                              | S–M          |
| 4     | Navigation adapters; internal emitter replaces `reframed:navigate`; delete Qwik workaround in strict; `navigation-adapters` suite                                 | M            |
| 5     | Bake: matrix in CI, adopter validation, benchmark gates; deprecation release (§6.1); flip default to `strict`; then delete `main-patches.ts`                      | S + calendar |

Phases 1–4 each land independently shippable behind the flag, per the project's incremental-release
practice.
