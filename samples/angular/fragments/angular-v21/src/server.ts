import {
	AngularNodeAppEngine,
	createNodeRequestHandler,
	isMainModule,
	writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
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
	const port = process.env['PORT'] || 4201;
	app.listen(port, (error) => {
		if (error) {
			throw error;
		}
		console.log(`Angular 21 fragment listening on http://localhost:${port}`);
	});
}

// Used by the Angular CLI's dev server and build
export const reqHandler = createNodeRequestHandler(app);
