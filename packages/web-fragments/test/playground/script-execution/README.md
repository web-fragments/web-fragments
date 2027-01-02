# Script execution tests

These tests cover every way to load and run a script in a browser that we know of. [SCRIPT-EXECUTION.md](../../../src/elements/reframed/SCRIPT-EXECUTION.md) describes how Web Fragments supports them, and [SCRIPT-EXECUTION-COVERAGE.md](../../../src/elements/reframed/SCRIPT-EXECUTION-COVERAGE.md), which is generated from the tests, lists all of them.

## How they work

A page should do the same as a fragment as it does on its own. So a case is a page that logs what it does. The test opens it twice in the same browser, on its own and as a fragment, and both logs must be the expected one.

The log catches the three things that go wrong with scripts:

- **A script doesn't run, or runs twice:** an entry is missing, or there's one too many.
- **The order is wrong:** so are the entries.
- **A script runs in the wrong realm:** `log()` records the realm that calls it. An entry of the app shell's realm starts with `HOST:`, and one of a frame of the page's own with `child:`.

The page on its own shows that the expected log is right. When a new version of a browser changes its behavior, the test fails with the change in the standalone log, so it isn't mistaken for a bug of ours.

## Run them

From `packages/web-fragments/test/playground`:

```sh
PIERCING=true pnpm exec playwright test playground/script-execution/     # pierced fragments
PIERCING=false pnpm exec playwright test playground/script-execution/    # fetched fragments
PIERCING=true pnpm exec playwright test playground/script-execution/ -g dynamic-async-false --project=firefox
```

## Add a case

Add it to the file in [cases](./cases) that fits its area:

```ts
{
	id: 'dynamic-async-false-order',
	title: 'External scripts with async = false run in the order in which they were inserted',
	spec: `${HTML}scripting.html#script-processing-src-sync`,
	html: `<!doctype html>
<html>
	<body>
		<script>
			for (const src of ['slow.js', 'fast.js']) {
				const script = document.createElement('script');
				script.src = src;
				script.async = false;
				document.body.append(script);
			}
		</script>
	</body>
</html>`,
	files: { 'slow.js': { body: `log('slow');`, delay: 200 }, 'fast.js': `log('fast');` },
	expected: ['slow', 'fast'],
},
```

- Log one thing for each step whose order matters, and nothing else. Never rely on a script being fast: use `delay` to make the wrong order likely.
- If the platform leaves the order of some entries open, put them into an inner array.
- If browsers behave differently from each other, `expected` is what the specification says, and `native` has the browsers that differ.
- Policies need both `headers`, for the page on its own, and `fragmentRealmHeaders`, for the fragment.
- To send the rest of the HTML late, put `<!--wait-for:name-->` into it. The server sends what follows once the page has fetched `name`, or after a second.
- [types.ts](./types.ts) describes the other fields.

Then run `pnpm generate:coverage`, which updates the table. The tests fail if it's outdated.

## Known gaps

If the page behaves differently as a fragment, first try to fix that. If it can't be fixed, or not at an acceptable cost, add the case to [known-gaps.ts](./known-gaps.ts), with the reason why and what it would take. Its test is skipped in the browsers and modes that are listed there.

With `KNOWN_GAPS=true` these tests run too, and those that pass are reported as failures, because the gap is gone. Do that after an update of the browsers, or a change of the design:

```sh
KNOWN_GAPS=true PIERCING=true pnpm exec playwright test playground/script-execution/
```

A few gaps depend on timing, such as `handler-attr-video-error`, and pass now and then. Repeat a test with `--repeat-each=10` before you remove its gap.

A way that can't be tested here goes to the `untested` list of its file, with the reason and what we expect to happen.
