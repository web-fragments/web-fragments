import {
	AngularNodeAppEngine,
	createNodeRequestHandler,
	isMainModule,
	writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { FragmentGateway } from 'web-fragments/gateway';
import { getNodeMiddleware } from 'web-fragments/gateway/node';

const browserDistFolder = join(import.meta.dirname, '../browser');

// scripts/with-fragments.mjs starts the fragments and sets the endpoint variables to their URLs
const gateway = new FragmentGateway();

// Logs why a fragment couldn't be loaded, and shows a message in its place
const showUnavailable = (name: string) => (request: Request, failure: Response | Error) => {
	console.error(`Couldn't load the ${name} fragment from ${request.url}:`, failure);
	const html = `<p>The ${name} fragment is unavailable.</p>`;
	return { response: new Response(html, { headers: { 'content-type': 'text/html' } }) };
};

// Each fragment is registered twice with the same config, to compare the two ways to load it: the gateway pierces the
// first one into the page, and the browser fetches the second one when "Toggle host" is clicked. The pierced one has to
// be registered first: the request for a page doesn't name a fragment, so the gateway takes the first one that matches.
// Its id is the name of the directory with the scripts and styles, /__wf/<fragmentId>/, which both of them load.

// Angular 21 with Zone.js: rendered on the server, hydrated in the browser
const angularV21 = {
	routes: { navigations: ['/angular-v21-page/:_*'] },
	endpoint: process.env['ANGULAR_V21_ENDPOINT']!,
	onEndpointFetchError: showUnavailable('Angular 21'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.angular-v21', ...angularV21 });
gateway.registerFragment({
	fragmentId: 'dev.web-fragments.samples.angular-v21-no-piercing',
	...angularV21,
	piercing: false,
});

// Angular 20: Zone.js, rendered in the browser
const angularV20 = {
	routes: { navigations: ['/angular-v20-page/:_*'] },
	endpoint: process.env['ANGULAR_V20_ENDPOINT']!,
	onEndpointFetchError: showUnavailable('Angular 20'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.angular-v20', ...angularV20 });
gateway.registerFragment({
	fragmentId: 'dev.web-fragments.samples.angular-v20-no-piercing',
	...angularV20,
	piercing: false,
});

const app = express();
const angularApp = new AngularNodeAppEngine();

// The gateway goes first: it proxies the fragments' requests, and pierces the fragments
// into the pages that Angular renders below
app.use(getNodeMiddleware(gateway, { mode: process.env['NODE_ENV'] === 'production' ? 'production' : 'development' }));

app.use(express.static(browserDistFolder, { maxAge: '1y', index: false, redirect: false }));

app.use((req, res, next) => {
	angularApp
		.handle(req)
		.then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
		.catch(next);
});

if (isMainModule(import.meta.url)) {
	const server = app.listen(Number(process.env['PORT'] ?? 4000), '127.0.0.1', (error) => {
		if (error) {
			throw error;
		}
		console.log(`Angular host running at http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	});
}

// Used by the Angular CLI's dev server and build
export const reqHandler = createNodeRequestHandler(app);
