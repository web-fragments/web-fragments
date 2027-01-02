# Execution comparison

A fragment should run as if Web Fragments weren't there. To check that, [Callamity](https://github.com/IgorMinar/callamity) records the function calls of each scenario's `fragment.html` in Chromium, once as a page of its own, and once as a fragment in a minimal app shell ([`index.html`](./index.html)), and compares them. CI does this for every change to the package.

```sh
# in packages/web-fragments/test/playground
pnpm compare-executions                         # all scenarios, with and without piercing
pnpm compare-executions web-components zone-js  # only these
PIERCING=false pnpm compare-executions          # only without piercing
```

Only the page load is compared, not what the specs do afterwards. The scenarios' own app shells aren't used, because their scripts would be differences as well.

## When it fails

The output lists each new difference with the place in the code, and what to do next. Below that, there's a bug report for each scenario: what the two versions do, the source code and the call stack. In CI, you find the same in the summary of the job.

For more, open the reports of the scenario in `node_modules/.wf-playground-tests/execution-comparison/<pierced or fetched>/`:

- `<scenario>.html` steps through both executions, back and forth, around the place where they start to diverge. Start here.
- `<scenario>.md` is the bug report. It's a good start for an issue, and for an agent.
- `<scenario>.json` has everything that was found, for tools and agents.

There are reports for every scenario with a difference, also for the known ones. The CI job uploads them all, and its summary has the command to download them.

## Known differences

What we know about is in `known-differences/`, in one file with and one without piercing:

```jsonc
"web-components": {
	"custom-element-registry": ["missing (anonymous class)#connectedCallback"]
}
```

The format is like the one of [the known failures of web-platform-tests](../../wpt/README.md#known-failures), and so are the rules. The comparison fails in both directions: when there's a new difference, and also when a known one is gone. When your change fixes one, update the files and commit them:

```sh
pnpm compare-executions web-components --update
```

Every difference has a cause from [`causes.ts`](./causes.ts), with the issue that tracks it. `--update` gives a new difference the cause `uninvestigated`. Change it by hand when you know better, and later updates keep it. Fix new differences if you can: a maintainer has to agree before they become known.

The scenarios in `known-differences/skipped.jsonc` can't be compared. Add a new scenario there if its fragment has no scripts.
