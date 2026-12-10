import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

// The Worker is type-checked with the DOM's fetch types, like the web-fragments gateway it imports.
interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
	DEV_MODE?: string;
}

// Initialize the FragmentGateway
const gateway = new FragmentGateway({
	piercingStyles: `<style id="fragment-piercing-styles" type="text/css">
    web-fragment-host[data-piercing="true"] {
      position: absolute;
      z-index: 9999999999999999999999999999999;
    }
  </style>`,
});

// Register fragments
gateway.registerFragment({
	fragmentId: 'remix',
	piercingClassNames: ['remix'],
	routePatterns: ['/remix-page/:_*', '/_fragment/remix/:_*'],
	endpoint: 'http://localhost:3000',
	onSsrFetchError: () => ({
		response: new Response('<p>Remix fragment not found</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

gateway.registerFragment({
	fragmentId: 'qwik',
	piercingClassNames: ['qwik'],
	routePatterns: ['/qwik-page/:_*', '/_fragment/qwik/:_*'],
	endpoint: 'http://localhost:8123',
	forwardFragmentHeaders: ['x-fragment-name'],
	onSsrFetchError: () => ({
		response: new Response('<p>Qwik fragment not found</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

// A tiny fragment deployed on its own origin, embedded on the home page via <web-fragment src>
gateway.registerFragment({
	fragmentId: 'party-button',
	routePatterns: ['/__wf/dev.web-fragments.demos.fragments.party-button/:_*'],
	endpoint: 'https://party-button.fragments.demos.web-fragments.dev',
});

const middlewareByMode = {
	development: getWebMiddleware(gateway, { mode: 'development' }),
	production: getWebMiddleware(gateway, { mode: 'production' }),
};

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const middleware = middlewareByMode[env.DEV_MODE === 'true' ? 'development' : 'production'];

		// Requests the gateway doesn't handle go to the host app's static assets.
		// `run_worker_first` in wrangler.toml sends every request through this Worker first,
		// and `not_found_handling` serves index.html for the app's client-side routes.
		return middleware(request, () => env.ASSETS.fetch(request));
	},
};
