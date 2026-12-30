# web-platform-tests

[web-platform-tests](https://github.com/web-platform-tests/wpt) (WPT) is the test suite that browser vendors share to check that their browsers implement the web platform the same way. We run a part of it as fragments, to find out what a fragment does differently from a page of its own. It's our compatibility benchmark, and it runs in CI for every change to the package, split over several jobs.

```sh
pnpm wpt setup                  # once: checks out the tests that we use (about 100 MB)
pnpm wpt                        # runs all tests
pnpm wpt scripts                # runs one area
pnpm wpt dom/nodes/moveBefore   # runs one directory or test, and prints why it fails with --verbose
pnpm wpt score                  # prints the score
```

The areas are listed in [`suite.ts`](./suite.ts): `dom`, `events`, `scripts`, `web-components`, `parsing`, `html`, `navigation`, `iframes`, `selection` and `css`. When you work on script execution, for example, `pnpm wpt scripts` is all you need until your change is ready.

## How it works

The tests are a git submodule in `third_party/wpt`, pinned to one commit and never modified. Git doesn't check it out by itself, because all of WPT is more than 500 MB. `pnpm wpt setup` checks out only the directories that we use. Run it again when the pinned commit changes. The runner tells you when that's necessary.

Each test is an HTML page, or a script that a page is generated for. The runner loads it twice in the same browser: as a page of its own, and with Web Fragments. Only the subtests that pass as a page of its own count, so what's left is caused by Web Fragments and not by the browser. A page that finishes on its own, but times out or ends with an error as a fragment, has one more failure, even if all subtests that it reported pass: "The page finishes without a timeout or an error".

How a test does on its own only changes with the tests, the browser or the runner. So the runner stores that in `node_modules/.wpt-baseline` ([`baseline.ts`](./baseline.ts)), and only runs a test there again if it does something new with Web Fragments. It stores only tests that pass completely, so a stored result can't hide a failure. `--update`, `--all` and `--repeat` always run everything, and so does a run with local changes in `third_party/wpt`. CI keeps the stored results in a cache.

There are three modes:

- `pierced` (default): the test is a fragment that the gateway pierces into an app shell that contains nothing else
- `fetched`: the same, but the fragment isn't pierced, so `<web-fragment>` fetches it
- `host`: the test is a normal page, with the patches that Web Fragments installs in the page that contains the fragments. It shows whether we break the app shell's own code.

CI runs `pierced` and `host` in Chromium. Only these have known failures and a score. The other modes and browsers just list what fails.

The gateway handles all requests like it does for a real app. Nothing is routed around it to make a test pass. The only file we replace is `testharnessreport.js`, which web-platform-tests provides for that purpose. Ours reports the results to the runner.

## Known failures

A fragment doesn't pass everything yet. What fails is in `known-failures/`, one file for each mode and area. A comment at the top describes the file, and links to the tests on [wpt.live](https://wpt.live), where you can run them in your browser:

```jsonc
"/dom/nodes/Text-splitText.html": {
	"of": 6,
	"fails": { "host-realm-objects": ["Split text after end of data"] }
}
```

CI fails when a test does something else than what these files say, in both directions: when a subtest that used to pass fails, and also when a known failure passes. So the files are always right, and a change in our compatibility shows up in the diff of the pull request that causes it.

There's one exception: when more than 50 subtests of a test fail, but not all, the file has only their number. If one of them gets fixed while another one breaks, the number stays the same, and CI doesn't notice.

When your change fixes tests, update the files and commit them:

```sh
pnpm wpt dom --update
```

A few tests do something else on macOS than on Linux, where CI runs. So before you commit, it's best to use the results of CI. When the `wpt` jobs fail, their summary has the commands for that run:

```sh
gh run download <run id> --repo web-fragments/web-fragments --pattern 'wpt-results-*' --dir /tmp/wpt-results-<run id> &&
  pnpm wpt --mode pierced --mode host --from /tmp/wpt-results-<run id> --update
```

`--update` lists the new failures that it adds. Fix them if you can: a maintainer has to agree before they become known failures.

### Causes

Every failure has a cause, and the causes are in [`causes.ts`](./causes.ts) with the issue that tracks them. `--update` gives a new failure the cause `uninvestigated`, unless all other failures of the test have the same one. Change it by hand when you know better, and later updates keep it.

A cause is a `gap` that we want to fix, or `wont-fix` with a reason. The maintainers decide what we won't fix, for example because the fix would slow down every fragment.

### Leaks

A fragment must not touch the page that contains it. The app shell contains nothing but the fragment, so the runner can check after each test that these are still the same:

- the globals of the app shell, all built-in objects, and everything else that can be reached from its `window`
- its custom elements
- its document outside of `<web-fragment>`, including attributes and adopted stylesheets
- in Chromium, which scripts, modules and event handlers ran in its realm: none of them may come from the fragment

What a test changes there is listed in its `leaks`, and CI enforces it in both directions, like failures:

```jsonc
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

Some tests say nothing about Web Fragments, because the browser itself passes none of their subtests, or doesn't do the same each time. They're listed in `known-failures/<browser>/skipped.jsonc`, and only run with `--all`. `--update` adds tests to the list. Together with `--all`, it also removes unsupported tests that the browser passes now. Unstable tests stay on the list until somebody removes them, because passing once says little. If the browser passes nothing of a test that isn't on the list, CI fails, because then nothing was compared.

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

Then open a pull request. If its `wpt` jobs fail, because a few tests do something else on Linux, update the known failures again with the results of CI, as described above.
