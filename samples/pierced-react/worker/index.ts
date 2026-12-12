import { env } from 'cloudflare:workers';
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

// The Worker is type-checked with the DOM's fetch types, like the web-fragments gateway it imports.
interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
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
	fragmentId: 'react-router',
	piercingClassNames: ['react-router'],
	routePatterns: ['/rr-page/:_*', '/_fragment/react-router/:_*'],
	endpoint: env.REACT_ROUTER_ENDPOINT ?? 'http://localhost:3000',
	onSsrFetchError: () => ({
		response: new Response('<p>React Router fragment not found</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

gateway.registerFragment({
	fragmentId: 'qwik-v1',
	piercingClassNames: ['qwik-v1'],
	routePatterns: ['/qwik-v1-page/:_*', '/_fragment/qwik-v1/:_*'],
	endpoint: env.QWIK_V1_ENDPOINT ?? 'http://localhost:8123',
	forwardFragmentHeaders: ['x-fragment-name'],
	onSsrFetchError: () => ({
		response: new Response('<p>Qwik fragment not found</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

gateway.registerFragment({
	fragmentId: 'qwik-v2',
	piercingClassNames: ['qwik-v2'],
	routePatterns: ['/qwik-v2-page/:_*', '/_fragment/qwik-v2/:_*'],
	endpoint: env.QWIK_V2_ENDPOINT ?? 'http://localhost:8124',
	forwardFragmentHeaders: ['x-fragment-name'],
	onSsrFetchError: () => ({
		response: new Response('<p>Qwik 2 fragment not found</p>', {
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

// `vite dev` runs the gateway in development mode, a `vite build` for deployment in production mode
const middleware = getWebMiddleware(gateway, { mode: import.meta.env.DEV ? 'development' : 'production' });

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		// Requests the gateway doesn't handle go to the host app's static assets.
		// `runWorkerFirst` in cloudflare.config.ts sends every request through this Worker first,
		// and `notFoundHandling` serves index.html for the app's client-side routes.
		return middleware(request, () => env.ASSETS.fetch(request));
	},
};
