# web-platform-tests

[web-platform-tests](https://github.com/web-platform-tests/wpt) (WPT) is the test suite that browser vendors share to check that their browsers implement the web platform the same way. We run a part of it as fragments, to find out what a fragment does differently from a page of its own. It's our compatibility benchmark, and it runs in CI for every change to the package.

```sh
pnpm wpt setup                  # once: checks out the tests that we use (about 100 MB)
pnpm wpt                        # runs all tests
pnpm wpt scripts                # runs one area
pnpm wpt dom/nodes/moveBefore   # runs one directory or test, and prints why it fails with --verbose
pnpm wpt score                  # prints the score
```

The areas are listed in [`suite.ts`](./suite.ts): `dom`, `events`, `scripts`, `web-components`, `parsing`, `html`, `navigation`, `iframes`, `selection` and `css`. When you work on script execution, for example, `pnpm wpt scripts` is all you need until your change is ready.

## How it works

The tests are a git submodule in `third_party/wpt`, pinned to one commit and never modified. Git doesn't check it out by itself, because all of WPT is more than 500 MB. `pnpm wpt setup` checks out only the directories that we use.

Each test is an HTML page, or a script that a page is generated for. The runner loads it twice in the same browser: as a page of its own, and with Web Fragments. Only the subtests that pass as a page of its own count, so what's left is caused by Web Fragments and not by the browser.

There are three modes:

- `pierced` (default): the test is a fragment that the gateway pierces into an app shell that contains nothing else
- `fetched`: the same, but the fragment isn't pierced, so `<web-fragment>` fetches it
- `host`: the test is a normal page, with the patches that Web Fragments installs in the page that contains the fragments. It shows whether we break the app shell's own code.

The gateway handles all requests like it does for a real app. Nothing is routed around it to make a test pass. The only file we replace is `testharnessreport.js`, which web-platform-tests provides for that purpose. Ours reports the results to the runner.

## Known failures

A fragment doesn't pass everything yet. What fails is in `known-failures/`, one file for each browser, mode and area:

```json
"/dom/nodes/Text-splitText.html": {
	"of": 6,
	"fails": { "host-realm-objects": ["Split text after end of data"] }
}
```

CI fails when a test does something else than what these files say, in both directions: when a subtest that used to pass fails, and also when a known failure passes. So the files are always right, and every change in our compatibility shows up in the diff of the pull request that causes it.

When your change fixes tests, update the files and commit them:

```sh
pnpm wpt dom --update
```

Results can also come from CI: download the `wpt-results-*` artifacts of a run into a directory, and run `pnpm wpt --from <directory> --update`.

### Causes

Every failure has a cause, and the causes are in [`causes.ts`](./causes.ts) with the issue that tracks them. `--update` recognizes some causes by their error messages. You can change the cause of a test by hand, and later updates keep it.

A cause is a `gap` that we want to fix, or `wont-fix` with a reason. The maintainers decide what we won't fix, for example because the fix would slow down every fragment.

### Leaks

A fragment must not touch the page that contains it. The app shell contains nothing but the fragment, so the runner can check after each test that these are still the same:

- the globals of the app shell, all built-in objects, and everything else that can be reached from its `window`
- its custom elements
- its document outside of `<web-fragment>`, including attributes and adopted stylesheets
- in Chromium, which scripts, modules and event handlers ran in its realm: none of them may come from the fragment

What a test changes there is listed in its `leaks`, and CI enforces it in both directions, like failures:

```json
"/html/semantics/scripting-1/the-script-element/nomodule-set-on-synchronously-loaded-classic-scripts.html": {
	"of": 2,
	"leaks": ["global: loaded", "inline script or event handler"]
}
```

A test can pass and still leak, so leaks don't count for the score. `pnpm wpt score` shows how many tests have some. What Web Fragments itself patches in the app shell is listed in [`host-page.ts`](./host-page.ts), and so are the things that fragments are meant to change, such as the title of the page.

### Flaky tests

A test that does something new runs two more times. If a subtest doesn't do the same each time, it's flaky: CI lists it in the summary of the job, but doesn't fail. `--update` adds it to the `flaky` list of the test, where it stays until somebody removes it. To look for flaky tests, run them several times:

```sh
pnpm wpt navigation --repeat 5
```

### Skipped tests

Some tests say nothing about Web Fragments, because the browser itself passes none of their subtests, or doesn't do the same each time. They're listed in `known-failures/<browser>/skipped.json`, and only run with `--all`. `--update` adds tests to the list, and removes those that the browser passes now.

## The score

`pnpm wpt score` calculates the score from the known failures, like [Interop](https://wpt.fyi/interop) does: a test counts for the part of its subtests that pass, and the score is the average of all tests. The rest is split into the gap, what we won't fix, and flaky subtests. All of them count against the score.

The score says how much of these tests pass as a fragment, among those that the browser passes. It isn't a percentage of the web platform, and it can't be compared with the numbers of a browser.

## What we don't run

The runner leaves out tests of the same directories that it can't run yet: those that need more of WPT's own server than [`server.ts`](./server.ts) does (several origins, https or Python handlers) or real clicks and key presses, tests that only run in a worker, XHTML and SVG documents, manual tests, and tentative tests, whose features aren't part of a standard yet. The directories that we don't run at all are mostly about things that Web Fragments has no part in, such as layout and media.

## Updating web-platform-tests

```sh
pnpm wpt setup --latest
pnpm wpt --mode pierced --mode host --all --update
git add third_party/wpt packages/web-fragments/test/wpt/known-failures
```
