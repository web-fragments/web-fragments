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

// Logs why a fragment couldn't be loaded, and shows a message in its place
const showNotFound = (name: string) => (request: Request, failure: Response | Error) => {
	console.error(`Couldn't load the ${name} fragment from ${request.url}:`, failure);
	const html = `<p>${name} fragment not found</p>`;
	return { response: new Response(html, { headers: { 'content-type': 'text/html' } }) };
};

// Each fragment is registered twice with the same config, to compare the two ways to load it: the gateway pierces the
// first one into the page, and the browser fetches the second one when "Toggle host" is clicked. The pierced one has to
// be registered first: the request for a page doesn't name a fragment, so the gateway takes the first one that matches.
// Its id is the name of the directory with the scripts and styles, /__wf/<fragmentId>/, which both of them load.
const reactRouter = {
	piercingClassNames: ['react-router'],
	routes: { navigations: ['/rr-page/:_*'] },
	endpoint: env.REACT_ROUTER_ENDPOINT,
	onEndpointFetchError: showNotFound('React Router'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.react-router', ...reactRouter });
gateway.registerFragment({
	fragmentId: 'dev.web-fragments.samples.react-router-no-piercing',
	...reactRouter,
	piercing: false,
});

const qwikV1 = {
	piercingClassNames: ['qwik-v1'],
	routes: { navigations: ['/qwik-v1-page/:_*'] },
	endpoint: env.QWIK_V1_ENDPOINT,
	forwardFragmentHeaders: ['x-fragment-name'],
	onEndpointFetchError: showNotFound('Qwik'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v1', ...qwikV1 });
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v1-no-piercing', ...qwikV1, piercing: false });

const qwikV2 = {
	piercingClassNames: ['qwik-v2'],
	routes: { navigations: ['/qwik-v2-page/:_*'] },
	endpoint: env.QWIK_V2_ENDPOINT,
	forwardFragmentHeaders: ['x-fragment-name'],
	onEndpointFetchError: showNotFound('Qwik 2'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v2', ...qwikV2 });
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v2-no-piercing', ...qwikV2, piercing: false });

// A tiny fragment deployed on its own origin, embedded on the home page via <web-fragment src>.
// PARTY_BUTTON_ENDPOINT can point it to another server, as the samples' tests do.
gateway.registerFragment({
	// the gateway sends everything under /__wf/<fragmentId>/ to the fragment, so it needs no routes
	fragmentId: 'dev.web-fragments.demos.fragments.party-button',
	endpoint: env.PARTY_BUTTON_ENDPOINT,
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
