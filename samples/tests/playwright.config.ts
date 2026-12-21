import { defineConfig, devices } from '@playwright/test';
import { mkdirSync } from 'node:fs';

/**
 * Tests the sample apps end to end: each host app with its gateway, and the fragments it embeds.
 *
 * `pnpm test` builds the samples, and Playwright then starts the fragments once and every host next to each other.
 * The hosts share these fragments instead of starting their own, because their endpoint variables are set.
 *
 * Netlify Dev chooses its own available port. The other servers listen on port 0, so several test runs
 * can run at once. Playwright starts the servers one by one in the order below, waits until each has printed its URL,
 * and stores the URL in an environment variable. The servers started later, this config in Playwright's workers, and
 * globalSetup read the URLs from there.
 */

// The fragments, and the variables that the hosts' gateways read the fragments' URLs from
const fragments = [
	{ filter: 'pierced-react___react-router-fragment', command: 'preview', urlVariable: 'REACT_ROUTER_ENDPOINT' },
	{ filter: 'pierced-react___qwik-v1-fragment', command: 'serve', urlVariable: 'QWIK_V1_ENDPOINT' },
	{ filter: 'pierced-react___qwik-v2-fragment', command: 'serve', urlVariable: 'QWIK_V2_ENDPOINT' },
	{ filter: 'angular___angular-v21-fragment', command: 'start', urlVariable: 'ANGULAR_V21_ENDPOINT' },
	{ filter: 'angular___angular-v20-fragment', command: 'start', urlVariable: 'ANGULAR_V20_ENDPOINT' },
];

// The host apps, and the spec file that tests each kind of host
const hosts = [
	{
		name: 'pierced-react-dev',
		spec: 'pierced-react',
		urlVariable: 'PIERCED_REACT_DEV_URL',
		command: 'pnpm -C ../pierced-react exec vite dev --port 0',
	},
	{
		name: 'pierced-react-preview',
		spec: 'pierced-react',
		urlVariable: 'PIERCED_REACT_PREVIEW_URL',
		command: 'pnpm -C ../pierced-react exec vite preview --port 0',
	},
	{
		name: 'netlify',
		spec: 'netlify',
		urlVariable: 'NETLIFY_URL',
		// Netlify Dev doesn't forward shell variables to Edge Functions. Bundle the fragment URL once it's known.
		command: 'pnpm -C ../netlify build && pnpm -C ../netlify dev',
	},
	{
		name: 'express',
		spec: 'node-servers',
		urlVariable: 'EXPRESS_URL',
		command: 'pnpm -C ../node-servers exec tsx app/server/src/express.ts',
	},
	{
		name: 'connect',
		spec: 'node-servers',
		urlVariable: 'CONNECT_URL',
		command: 'pnpm -C ../node-servers exec tsx app/server/src/connect.ts',
	},
	{
		name: 'angular-dev',
		spec: 'angular',
		urlVariable: 'ANGULAR_DEV_URL',
		command: 'pnpm -C ../angular exec ng serve --port 0',
	},
	{
		name: 'angular',
		spec: 'angular',
		urlVariable: 'ANGULAR_URL',
		command: 'pnpm -C ../angular start',
	},
];

// Under Bazel a test target tests one host (WF_HOST). There is no pnpm there: tools/samples/serve.mjs starts the
// fragments and then the host from their Bazel-built outputs, and only the host's output reaches stdout.
const BAZEL = !!process.env.BAZEL_TEST;
if (BAZEL) {
	hosts.splice(0, hosts.length, ...hosts.filter((host) => host.name === process.env.WF_HOST));
	mkdirSync(`${process.env.TEST_TMPDIR}/firefox-app-data`, { recursive: true });
}

// Matches the line in which a server prints its URL, and stores the URL in the variable
const waitForUrl = (variable: string) => ({
	stdout: new RegExp(`(?:Local:|Ready on|server ready:|running at)\\s+(?<${variable}>http://localhost:\\d+)(?:/|\\s)`),
});

function bazelWebServer() {
	const [host] = hosts;
	return {
		name: host.name,
		command: `${process.execPath} ../../tools/samples/serve.mjs react-router qwik-v1 qwik-v2 ${host.name}:0`,
		wait: waitForUrl(host.urlVariable),
		env: { HOME: process.env.TEST_TMPDIR ?? '' },
		timeout: 120_000,
	};
}

const browsers = [
	{ name: 'chromium', use: devices['Desktop Chrome'] },
	{
		name: 'firefox',
		use: {
			...devices['Desktop Firefox'],
			// Under Bazel on macOS Firefox can't create its application data folder in the home directory, which it
			// needs even with a temporary profile (as in the playground's config), so give it one in the test's temp dir
			...(BAZEL && process.platform === 'darwin'
				? { launchOptions: { env: { ...process.env, MOZ_APP_DATA: `${process.env.TEST_TMPDIR}/firefox-app-data` } } }
				: {}),
		},
	},
	{ name: 'webkit', use: devices['Desktop Safari'] },
];

export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	outputDir: BAZEL
		? `${process.env.TEST_UNDECLARED_OUTPUTS_DIR}/test-results`
		: 'node_modules/.samples-tests/test-results',

	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 0,
	// Under Bazel several test targets run at once, and each target declares how many cores it uses (WF_WORKERS)
	workers: process.env.WF_WORKERS ? Number(process.env.WF_WORKERS) : process.env.CI ? 2 : undefined,
	reporter: process.env.CI ? [['list'], ['github']] : [['list']],

	// Navigations in the samples go through a gateway that fetches the fragments, and the first request
	// to a host in dev mode waits for Vite to optimize dependencies
	timeout: 30_000,
	expect: { timeout: 10_000 },

	use: {
		trace: 'on-first-retry',
	},

	// One project per host and browser, such as `express:firefox`
	projects: hosts.flatMap((host) =>
		browsers.map((browser) => ({
			name: `${host.name}:${browser.name}`,
			testMatch: `${host.spec}.spec.ts`,
			use: { ...browser.use, baseURL: process.env[host.urlVariable] },
		})),
	),

	globalSetup: './global-setup.ts',

	webServer: BAZEL
		? bazelWebServer()
		: [
				...fragments.map((fragment) => ({
					name: fragment.filter,
					command: `pnpm --filter ${fragment.filter} ${fragment.command}`,
					wait: waitForUrl(fragment.urlVariable),
					timeout: 60_000,
				})),
				...hosts.map((host) => ({
					name: host.name,
					command: host.command,
					wait: waitForUrl(host.urlVariable),
					env: { PORT: '0' },
					timeout: 60_000,
				})),
			],
});
