import { bindings, defineConfig } from 'cf/config';

// Configures the gateway Worker for `vite dev`, `vite preview` and `cf deploy`.
export default defineConfig({
	worker: {
		name: 'pierced-react',
		compatibilityDate: '2026-12-01',
		entrypoint: './worker/index.ts',
		assets: {
			// serve index.html for the React app's client-side routes
			notFoundHandling: 'single-page-application',
			// The gateway must see every request, including navigations to the app's own routes,
			// so it can pierce fragments into the HTML it serves.
			runWorkerFirst: true,
		},
		env: {
			ASSETS: bindings.assets(),
			// The fragments' URLs. They aren't secret, but `vite preview` only reads secrets from its environment,
			// where vite.config.ts sets them: it uses the values that other variables had during the build.
			REACT_ROUTER_ENDPOINT: bindings.secret(),
			QWIK_V1_ENDPOINT: bindings.secret(),
			QWIK_V2_ENDPOINT: bindings.secret(),
			// The party button on the home page, a fragment deployed on its own origin. vite.config.ts sets its default,
			// and the samples' tests point it to a local stand-in.
			PARTY_BUTTON_ENDPOINT: bindings.secret(),
		},
	},
});
