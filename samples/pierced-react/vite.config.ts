import { spawn } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { announce, pickPort } from '../../scripts/ports';

// The fragments the gateway routes to, their default ports, and the variables that tell the gateway where they run
const fragments = [
	{ filter: 'pierced-react___react-router-fragment', port: 3000, endpointVariable: 'REACT_ROUTER_ENDPOINT' },
	{ filter: 'pierced-react___qwik-v1-fragment', port: 8123, endpointVariable: 'QWIK_V1_ENDPOINT' },
	{ filter: 'pierced-react___qwik-v2-fragment', port: 8124, endpointVariable: 'QWIK_V2_ENDPOINT' },
];

// https://vite.dev/config/
export default defineConfig(async ({ command }) => {
	// `vite dev` and `vite preview` also build and serve the fragments
	if (command === 'serve') {
		await startFragments();
	}

	return {
		build: {
			minify: false,
		},
		// The Cloudflare plugin runs the gateway Worker (worker/index.ts, configured in cloudflare.config.ts)
		// in workerd during `vite dev` and `vite preview`, and builds it with the app for `cf deploy`.
		// With inspectorPort 0 the Worker's debugger gets a free port.
		plugins: [react(), cloudflare({ inspectorPort: 0 })],
	};
});

async function startFragments() {
	for (const { filter, port: defaultPort, endpointVariable } of fragments) {
		// The fragment already runs if its endpoint is set, as in the samples' tests
		if (process.env[endpointVariable]) continue;

		const port = await pickPort(defaultPort);
		announce(filter, port, defaultPort);
		process.env[endpointVariable] = `http://localhost:${port}`;
		spawn('pnpm', ['--filter', filter, 'buildAndServe'], {
			stdio: ['ignore', 'inherit', 'inherit'],
			env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
		});
	}
}
