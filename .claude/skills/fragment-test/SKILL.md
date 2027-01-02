---
name: fragment-test
description: 'Generate a Playwright playground test scenario for this repo (index.html, fragment.html, spec.ts under packages/web-fragments/test/playground/<scenario>/). Use when adding a test for, or reproducing a bug in, web-fragments elements, reframed, or the gateway in a real browser.'
argument-hint: '[scenario-name] [what to test]'
---

Create a playground test scenario. Scenario and intent: $ARGUMENTS

If the scenario name or what to test is missing, ask. Before writing, look at one or two existing scenarios close to the request (for example `fragment-creation/`, `piercing/`, `reframed-init-events/`) and follow their style.

## How the playground works

- Each directory in `packages/web-fragments/test/playground/` is one scenario, and its fragment's id is **`test.` followed by the directory name**.
- `vite.config.ts` registers every scenario directory with a `FragmentGateway`: `fragmentId: 'test.<dir>'`, `routes: { navigations: ['/<dir>/:_*'], assets: ['/<dir>/:_*'] }` (the scenario's files are in its folder, not in `/__wf/test.<dir>/`), endpoint = the Vite server itself, `piercing` on unless `PIERCING=false`. Per-scenario gateway options (such as `fragmentRealmHeaders`) go in the `switch (name)` block there. A warning about the config is an error.
- A browser request to `/<dir>/` goes through the gateway and serves `index.html` (the host page). The gateway's own request for the fragment serves `fragment.html` from the same directory.
- Both pages import from `'web-fragments'`, which resolves to the package source.
- The whole suite runs twice, with `PIERCING=true` and `PIERCING=false` (`pnpm test:playground:pierced` / `:nonpierced`), on Chromium, Firefox and WebKit.

## Files to create in `<scenario-name>/`

**index.html** (host page):

```html
<!doctype html>
<html>
	<head>
		<meta charset="UTF-8" />
		<title>WF Playground: <scenario-name></title>
	</head>
	<body>
		<h1>WF Playground: <scenario-name></h1>

		<script type="module">
			import { initializeWebFragments } from 'web-fragments';
			initializeWebFragments();
		</script>

		<web-fragment fragment-id="test.<scenario-name>"></web-fragment>
	</body>
</html>
```

**fragment.html** (fragment content; its scripts run in the fragment realm):

```html
<!doctype html>
<html>
	<head>
		<meta charset="UTF-8" />
		<title><scenario-name> fragment</title>
	</head>
	<body>
		<h2>hello world!</h2>
		<script>
			// fragment code under test
		</script>
	</body>
</html>
```

**spec.ts**:

```ts
import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

test('<scenario-name>', async ({ page }) => {
	await page.goto('/<scenario-name>/');

	const fragment = page.locator('web-fragment[fragment-id="test.<scenario-name>"]');

	await step('fragment renders', async () => {
		await expect(fragment.getByRole('heading')).toHaveText('hello world!');
	});

	await step('fragment JS runs in its own context', async () => {
		const fragmentContext = await getFragmentContext(fragment);
		expect(await fragmentContext.evaluate(() => document.title)).toBe('...');
	});
});
```

## Rules

- Always `beforeEach(failOnBrowserErrors)`: it fails the test on uncaught browser errors that would otherwise go unnoticed.
- `getFragmentContext()` takes the `web-fragment` locator (it reads `fragment-id`) and returns the Playwright `Frame` of the fragment's reframed iframe, for `evaluate()` in the fragment's JS context.
- Locate fragment content through the fragment locator (`fragment.locator(...)`, `fragment.getByRole(...)`): it pierces the shadow root.
- Prefer auto-retrying assertions (`toHaveText`, `toBeVisible`, `toHaveCSS`) over `evaluate` plus `expect`.
- If behavior legitimately differs with piercing on or off, branch on `process.env.PIERCING`; never skip a browser without a comment explaining why.

## Run it

From `packages/web-fragments/test/playground` (browsers once with `pnpm install-browsers`):

```sh
PIERCING=true pnpm exec playwright test <scenario-name> --project=chromium
PIERCING=false pnpm exec playwright test <scenario-name>
```

Run the scenario in both piercing modes before calling it done.
