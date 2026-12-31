import {
	AngularNodeAppEngine,
	createNodeRequestHandler,
	isMainModule,
	writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();

// The fragment's scripts and styles, at the deployUrl in angular.json: a path that the host's gateway routes to this fragment
app.use(
	'/__wf/dev.web-fragments.samples.angular-v21',
	express.static(browserDistFolder, { maxAge: '1y', index: false, redirect: false }),
);

// Everything else renders the Angular app
app.use((req, res, next) => {
	angularApp
		.handle(req)
		.then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
		.catch(next);
});

if (isMainModule(import.meta.url)) {
	// Without PORT, the operating system picks a free port
	const server = app.listen(Number(process.env['PORT'] ?? 0), '127.0.0.1', (error) => {
		if (error) {
			throw error;
		}
		console.log(`Angular 21 fragment running at http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	});
}

// Used by the Angular CLI's dev server and build
export const reqHandler = createNodeRequestHandler(app);
