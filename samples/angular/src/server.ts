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

// Angular 21 with Zone.js: rendered on the server, hydrated in the browser
gateway.registerFragment({
	fragmentId: 'angular-v21',
	routePatterns: ['/angular-v21-page/:_*', '/__wf/dev.web-fragments.samples.angular-v21/:_*'],
	endpoint: process.env['ANGULAR_V21_ENDPOINT']!,
	onSsrFetchError: () => ({
		response: new Response('<p>The Angular 21 fragment is unavailable.</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
});

// Angular 20: Zone.js, rendered in the browser
gateway.registerFragment({
	fragmentId: 'angular-v20',
	routePatterns: ['/angular-v20-page/:_*', '/__wf/dev.web-fragments.samples.angular-v20/:_*'],
	endpoint: process.env['ANGULAR_V20_ENDPOINT']!,
	onSsrFetchError: () => ({
		response: new Response('<p>The Angular 20 fragment is unavailable.</p>', {
			headers: { 'content-type': 'text/html' },
		}),
	}),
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
	const server = app.listen(process.env['PORT'] ?? 4000, (error) => {
		if (error) {
			throw error;
		}
		console.log(`Angular host running at http://localhost:${(server.address() as AddressInfo).port}`);
	});
}

// Used by the Angular CLI's dev server and build
export const reqHandler = createNodeRequestHandler(app);
