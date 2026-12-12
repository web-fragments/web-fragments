import { defineConfig, devices } from '@playwright/test';
import { pickTestPorts } from '../../scripts/ports';

/**
 * Tests the sample apps end to end: each host app with its gateway, and the fragments it embeds.
 *
 * `pnpm test` builds the samples, and Playwright then starts the fragments once and every host next to each other.
 * The hosts get the fragments' endpoints, so they share these fragments instead of starting their own.
 *
 * The ports are defaults: a server whose port is taken, for example by the tests of another checkout, gets a free one.
 */

// The fragments, and the variables that tell the hosts' gateways where they run
const fragments = [
	{
		name: 'pierced-react___react-router-fragment',
		command: 'preview',
		port: 3000,
		endpointVariable: 'REACT_ROUTER_ENDPOINT',
	},
	{ name: 'pierced-react___qwik-v1-fragment', command: 'serve', port: 8123, endpointVariable: 'QWIK_V1_ENDPOINT' },
	{ name: 'pierced-react___qwik-v2-fragment', command: 'serve', port: 8124, endpointVariable: 'QWIK_V2_ENDPOINT' },
];

// The host apps, and the spec file that tests each kind of host. The Node.js servers read their port from PORT.
const hosts = [
	{
		name: 'pierced-react-dev',
		spec: 'pierced-react',
		port: 5173,
		command: (port: number) => `pnpm -C ../pierced-react exec vite dev --strictPort --port ${port}`,
	},
	{
		name: 'pierced-react-preview',
		spec: 'pierced-react',
		port: 4173,
		command: (port: number) => `pnpm -C ../pierced-react exec vite preview --strictPort --port ${port}`,
	},
	{
		name: 'express',
		spec: 'node-servers',
		port: 3005,
		command: () => 'pnpm -C ../node-servers exec tsx app/server/src/express.ts',
	},
	{
		name: 'connect',
		spec: 'node-servers',
		port: 3006,
		command: () => 'pnpm -C ../node-servers exec tsx app/server/src/connect.ts',
	},
];

const ports = await pickTestPorts(
	Object.fromEntries([...fragments, ...hosts].map((server) => [server.name, server.port])),
);
const url = (server: { name: string }) => `http://localhost:${ports[server.name]}`;

const endpoints = Object.fromEntries(fragments.map((fragment) => [fragment.endpointVariable, url(fragment)]));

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
			use: { ...browser.use, baseURL: url(host) },
		})),
	),

	webServer: [
		...fragments.map((fragment) => ({
			name: fragment.name,
			command: `pnpm --filter ${fragment.name} ${fragment.command}`,
			url: url(fragment),
			env: { PORT: String(ports[fragment.name]) },
			reuseExistingServer: false,
			timeout: 60_000,
		})),
		...hosts.map((host) => ({
			name: host.name,
			command: host.command(ports[host.name]),
			url: url(host),
			env: { ...endpoints, PORT: String(ports[host.name]) },
			reuseExistingServer: false,
			timeout: 60_000,
		})),
	],
});
