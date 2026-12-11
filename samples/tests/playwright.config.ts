import { defineConfig, devices } from '@playwright/test';

/**
 * Tests the sample apps end to end: each host app with its gateway, and the fragments it embeds.
 *
 * `pnpm test` builds the samples, and Playwright then starts the fragments once and every host next to each other.
 * The hosts don't start the fragments themselves here (SKIP_FRAGMENTS), so they can share them.
 */

// The fragments, on the ports the hosts' gateways route to
const fragments = [
	{ filter: 'pierced-react___react-router-fragment', command: 'preview', port: 3000 },
	{ filter: 'pierced-react___qwik-v1-fragment', command: 'serve', port: 8123 },
	{ filter: 'pierced-react___qwik-v2-fragment', command: 'serve', port: 8124 },
	{ filter: 'angular___angular-v21-fragment', command: 'start', port: 4201 },
	{ filter: 'angular___angular-v20-fragment', command: 'start', port: 4202 },
];

// The host apps, and the spec file that tests each kind of host
const hosts = [
	{ name: 'pierced-react-dev', spec: 'pierced-react', port: 5173, command: 'pnpm -C ../pierced-react exec vite dev' },
	{
		name: 'pierced-react-preview',
		spec: 'pierced-react',
		port: 4173,
		command: 'pnpm -C ../pierced-react exec vite preview',
	},
	{
		name: 'express',
		spec: 'node-servers',
		port: 3005,
		command: 'pnpm -C ../node-servers exec tsx app/server/src/express.ts',
	},
	{
		name: 'connect',
		spec: 'node-servers',
		port: 3006,
		command: 'pnpm -C ../node-servers exec tsx app/server/src/connect.ts',
	},
	{ name: 'angular-dev', spec: 'angular', port: 4200, command: 'pnpm -C ../angular exec ng serve --port 4200' },
	{ name: 'angular', spec: 'angular', port: 4000, command: 'pnpm -C ../angular start' },
];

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
			use: { ...browser.use, baseURL: `http://localhost:${host.port}` },
		})),
	),

	webServer: [
		...fragments.map((fragment) => ({
			name: fragment.filter,
			command: `pnpm --filter ${fragment.filter} ${fragment.command}`,
			url: `http://localhost:${fragment.port}`,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
		})),
		...hosts.map((host) => ({
			name: host.name,
			command: host.command,
			url: `http://localhost:${host.port}`,
			env: { SKIP_FRAGMENTS: 'true', PORT: String(host.port) },
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
		})),
	],
});
