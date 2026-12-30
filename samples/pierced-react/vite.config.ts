import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { endpointVariables, startFragment } from './fragments/start.ts';

// https://vite.dev/config/
export default defineConfig(async ({ command }) => {
	// `vite dev` and `vite preview` also build and serve the fragments the gateway routes to
	if (command === 'serve') {
		await Promise.all([ensureFragment('react-router'), ensureFragment('qwik-v1'), ensureFragment('qwik-v2')]);
		// The party button on the home page runs on its own origin, unless PARTY_BUTTON_ENDPOINT points it elsewhere
		process.env.PARTY_BUTTON_ENDPOINT ??= 'https://party-button.fragments.demos.web-fragments.dev';
	}

	return {
		server: { host: '127.0.0.1' },
		preview: { host: '127.0.0.1' },
		build: {
			minify: false,
		},
		// The Cloudflare plugin runs the gateway Worker (worker/index.ts, configured in cloudflare.config.ts)
		// in workerd during `vite dev` and `vite preview`, and builds it with the app for `cf deploy`.
		// inspectorPort 0 gives the Worker's debugger a free port.
		plugins: [react(), cloudflare({ inspectorPort: 0 })],
	};
});

/**
 * Starts a fragment and tells the gateway where it runs, unless the fragment's endpoint variable is already set because
 * it runs elsewhere (as in the samples' tests).
 */
async function ensureFragment(name: keyof typeof endpointVariables) {
	process.env[endpointVariables[name]] ??= await startFragment(name).url;
}
