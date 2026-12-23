# Benchmark

Measures what it costs to run an app as a fragment, in memory, CPU time and load time. It loads the same production build of an app in two ways:

- **standalone**: as a page of its own, without Web Fragments
- **as a fragment**: pierced by the gateway into a `<web-fragment>`, in an app shell that contains nothing else

The difference between the two is the overhead: the app shell's document, the `web-fragments` script, the hidden iframe that the fragment's scripts run in, and the patches that virtualize the DOM for them.

```sh
pnpm exec playwright install                # once
pnpm build:apps                             # builds the sample fragments
pnpm benchmark                              # Chromium
pnpm benchmark --browser firefox --browser webkit
pnpm benchmark --baseline upstream/main     # also compares with web-fragments at another commit
```

Other options are `--iterations` (default 20) and `--app` (repeatable, an id from `apps.ts`). The report is printed and written to `node_modules/.benchmark/report.md`, and every sample to `results.json` next to it. Close other programs while it runs.

## The apps

Three fragments from the [samples](../../../../samples) (React Router, Qwik 2 and Angular 21) are rendered on the server and hydrated or resumed in the browser. They're small, so they show the fixed cost of a fragment. `table-app/` is a React table with the operations of [js-framework-benchmark](https://github.com/krausest/js-framework-benchmark). It creates about 10,000 DOM nodes in the browser, and shows what the patches cost while an app runs.

## What it measures

| Metric                 | Chromium                                                                         | Firefox and WebKit                                   |
| ---------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Memory                 | JS heap, DOM and buffers of the page, after garbage collection                   | memory of all browser processes                      |
| CPU time to load       | CPU time of the page's main thread                                               | CPU time of all browser processes, in steps of 10 ms |
| Time until interactive | from the start of the navigation until the app is hydrated                       | same                                                 |
| Time of the operations | event dispatch, framework work and layout of one round of the table's operations | same                                                 |

Firefox and WebKit have no API for the memory and CPU time of a page. Their numbers include the browser itself, so their percentages can't be compared with Chromium's, and they are much noisier. Playwright's own scripts in each frame are part of them too. In Chromium the benchmark uses the Chrome DevTools Protocol directly to avoid that: Playwright's extra JavaScript contexts add about 1 MB to every page.

Things to keep in mind when you read the results:

- Most of the overhead is a fixed cost per fragment, so its share depends on the size of the app. Look at the absolute numbers, and compare them with your own app.
- The servers answer from memory on localhost. The time a real network or the fragment's own server takes isn't included, and neither is the CPU time that the gateway uses on the server.
- Every load starts with an empty cache.

## Regressions

With `--baseline`, the benchmark builds `web-fragments` from both commits and measures them in turns on the same machine, so the result doesn't depend on how fast the machine is. The baseline uses the installed dependencies, not the ones of its own commit.

The benchmark fails if an app that runs as a fragment costs much more than with the baseline:

- **Memory**: more than 0.1 MB more. Memory after garbage collection barely varies between runs, so even a small increase is real.
- **Time** (all other metrics): the overhead over standalone more than doubles, and grows by at least 10 ms. Time is noisy on shared CI machines, so this only catches severe regressions. For smaller ones, look at the "Change" column.

For both, the middle halves of the two sets of samples must not overlap either, because that is a sign of noise.

The `benchmark` job in [ci.yml](../../../../.github/workflows/ci.yml) does this in Chromium for pull requests that change the package's source or the benchmark, and again in the merge queue. The report is in the job's summary. The job is part of the required `ci-passed` check, so a regression blocks the merge. If a change is worth its cost, raise the limit in `report.ts` in the same pull request, so that the cost gets reviewed too.
