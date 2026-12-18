import { defineConfig, devices } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * In order to reduce test rerun latency while ensuring we don't run tests against stale code, we run the tests as follows:
 * - if tests run via Playwright VSCode extension use `pnpm dev`
 * - if tests run from command line, run against the `pnpm preview`
 */
const VSCODE_MODE = !!process.env.VSCODE_CWD;
const PIERCING = process.env.PIERCING || true;
// Under Bazel the test runs from a read-only tree without pnpm, and writes its outputs to the directories Bazel provides
const BAZEL = !!process.env.BAZEL_TEST;
const BAZEL_VITE = `PIERCING=${PIERCING} ${process.execPath} node_modules/vite/bin/vite.js`;
const BAZEL_DIST = `${process.env.TEST_TMPDIR}/dist`;
const OUTPUT_ROOT = BAZEL ? `${process.env.TEST_UNDECLARED_OUTPUTS_DIR}` : 'node_modules/.wf-playground-tests';
const WEBSERVER_COMMAND = BAZEL
	? `${BAZEL_VITE} build --outDir ${BAZEL_DIST} && ${BAZEL_VITE} preview --outDir ${BAZEL_DIST} --port 0`
	: VSCODE_MODE
		? `PIERCING=${PIERCING} pnpm dev --port 0`
		: `PIERCING=${PIERCING} pnpm preview --port 0`;

/**
 * On macOS 27, Playwright's Firefox exits with "Could not find profile folder." when the app that runs the tests
 * (a terminal, an editor, or an agent) may not create ~/Library/Application Support/Firefox, which Firefox needs
 * even though Playwright gives it a temporary profile. Pointing MOZ_APP_DATA at a folder of our own avoids that.
 * See https://github.com/microsoft/playwright/issues/42768
 */
const FIREFOX_LAUNCH_OPTIONS =
	process.platform === 'darwin' ? { env: { ...process.env, MOZ_APP_DATA: firefoxAppData() } } : {};

function firefoxAppData() {
	const dir = BAZEL
		? `${process.env.TEST_TMPDIR}/firefox-app-data/`
		: fileURLToPath(new URL('node_modules/.wf-playground-tests/firefox-app-data/', import.meta.url));
	mkdirSync(dir, { recursive: true });
	return dir;
}

export default defineConfig({
	// Pick up all spec.ts files nested in the test apps
	testDir: '.',
	testMatch: '**/spec.ts',
	testIgnore: 'dist/**',

	outputDir: `${OUTPUT_ROOT}/test-results-piercing-${PIERCING}`,

	// Run all tests in parallel.
	fullyParallel: true,

	// Fail the build on CI if you accidentally left test.only in the source code.
	forbidOnly: !!process.env.CI,

	// Don't retry when running via VSCode plugin
	retries: VSCODE_MODE ? 0 : 3,

	// GitHub's runners have 4 vCPUs. 2 workers cut the test time by about a third on CI;
	// 4 workers saturate the CPU and are no faster. Locally, Playwright's default (half the CPU cores) is used.
	// Under Bazel several test targets run at once, and each target declares how many cores it uses (WF_WORKERS)
	workers: process.env.WF_WORKERS ? Number(process.env.WF_WORKERS) : process.env.CI ? 2 : undefined,

	// Reporter to use
	reporter: [['html', { outputFolder: `${OUTPUT_ROOT}/playwright-report-piercing-${PIERCING}`, open: 'never' }]],

	use: {
		// Base URL to use in actions like `await page.goto('/')`.
		baseURL: process.env.PLAYGROUND_URL,

		// Collect trace when retrying the failed test.
		trace: 'on-first-retry',
	},

	// Decrease timeout — we shouldn't need more than ten seconds as everything is local
	timeout: 10_000,

	// Configure projects for major browsers.
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chromium'], permissions: ['clipboard-read', 'clipboard-write'] },
		},
		{
			name: 'firefox',
			use: { ...devices['Desktop Firefox'], launchOptions: FIREFOX_LAUNCH_OPTIONS },
		},

		{
			name: 'webkit',
			use: { ...devices['Desktop Safari'] },
		},
	],

	globalSetup: './playwright.utils.ts',

	// Run your local dev server before starting the tests.
	webServer: {
		command: WEBSERVER_COMMAND,
		// The server listens on port 0, so the operating system gives it a free port and any number of test runs can run
		// at once. Playwright waits until Vite prints the URL, and stores it in PLAYGROUND_URL, where the workers read it.
		wait: { stdout: /Local:\s+(?<PLAYGROUND_URL>http:\/\/localhost:\d+)\// },
	},
});
