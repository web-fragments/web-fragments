import { defineConfig, devices } from '@playwright/test';
import { fragmentServers } from './fragment-servers';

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

// A local stand-in for the party button, a fragment deployed on its own origin that some hosts embed on their home page,
// so the tests don't depend on that deployment
const partyButton = { command: 'node party-button/server.mjs', urlVariable: 'PARTY_BUTTON_ENDPOINT' };

// The host apps, and the spec file that tests each kind of host
const hosts: { name: string; spec: string; urlVariable: string; command: string; hostname?: string }[] = [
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
		hostname: 'localhost',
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
	{
		name: 'live-chat-worker',
		spec: 'live-chat',
		urlVariable: 'LIVE_CHAT_WORKER_URL',
		// also runs the chat fragment, which this host reaches through a service binding
		command: 'pnpm -C ../live-chat dev:worker --port 0 --inspector-port 0',
	},
	{
		name: 'live-chat-node',
		spec: 'live-chat',
		urlVariable: 'LIVE_CHAT_NODE_URL',
		command: 'pnpm -C ../live-chat dev:node',
	},
];

// Matches the line in which a server prints its URL, and stores the URL in the variable. Netlify Dev can't be told which
// address to listen on. It listens on all of them, and prints a URL with `localhost`.
const waitForUrl = (variable: string, hostname = '127\\.0\\.0\\.1') => ({
	stdout: new RegExp(
		`(?:Local:|Ready on|server ready:|running at)\\s+(?<${variable}>http://${hostname}:\\d+)(?:/|\\s)`,
	),
});

const browsers = [
	{ name: 'chromium', use: devices['Desktop Chrome'] },
	{ name: 'firefox', use: devices['Desktop Firefox'] },
	{ name: 'webkit', use: devices['Desktop Safari'] },
];

export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	outputDir: 'node_modules/.samples-tests/test-results',

	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 0,
	workers: process.env.CI ? 2 : undefined,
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

	webServer: [
		...fragmentServers.map((fragment) => ({
			name: fragment.filter,
			command: `pnpm --filter ${fragment.filter} ${fragment.command}`,
			wait: waitForUrl(fragment.urlVariable),
			timeout: 60_000,
		})),
		{
			name: 'party-button',
			command: partyButton.command,
			wait: waitForUrl(partyButton.urlVariable),
			timeout: 60_000,
		},
		...hosts.map((host) => ({
			name: host.name,
			command: host.command,
			wait: waitForUrl(host.urlVariable, host.hostname),
			env: { PORT: '0' },
			timeout: 60_000,
		})),
	],
});
