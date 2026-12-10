import { spawn } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';

// https://vite.dev/config/
export default defineConfig(({ command }) => {
	// `vite dev` and `vite preview` also start the fragments the gateway routes to,
	// unless SKIP_FRAGMENTS is set because they already run (as in the samples' tests)
	if (command === 'serve' && !process.env.SKIP_FRAGMENTS) {
		buildAndServeFragment('qwik-v1');
		buildAndServeFragment('qwik-v2');
		buildAndServeFragment('react-router');
	}

	return {
		build: {
			minify: false,
		},
		// The Cloudflare plugin runs the gateway Worker (worker/index.ts, configured in cloudflare.config.ts)
		// in workerd during `vite dev` and `vite preview`, and builds it with the app for `cf deploy`.
		plugins: [react(), cloudflare()],
	};
});

function buildAndServeFragment(fragment: 'react-router' | 'qwik-v1' | 'qwik-v2') {
	spawn('pnpm', ['--filter', `pierced-react___${fragment}-fragment`, 'buildAndServe'], {
		stdio: ['ignore', 'inherit', 'inherit'],
		env: { ...process.env, NODE_ENV: 'production' },
	});
}
