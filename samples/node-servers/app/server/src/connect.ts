import connect from 'connect';
import type { ServerResponse } from 'http';
import serveStatic from 'serve-static';
import path from 'path';
import fs from 'fs';
import { getNodeMiddleware } from 'web-fragments/gateway/node';
import { FragmentGateway } from 'web-fragments/gateway';
import { listen } from './listen';

const app = connect();

// Initialize the FragmentGateway
const gateway = new FragmentGateway({
    piercingStyles: `
      <style id="fragment-piercing-styles" type="text/css">
        web-fragment-host[data-piercing="true"] {
          position: absolute;
          z-index: 1;
          top: 280px;
          left: 100px;

          @media (min-width: 768px) {
            top: 300px;
            left: 230px;
          }
        }
      </style>
    `,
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
    routePatterns: ['/rr-page/:_*'],
    endpoint: process.env.REACT_ROUTER_ENDPOINT!,
    onEndpointFetchError: showNotFound('React Router'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.react-router', ...reactRouter });
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.react-router-no-piercing', ...reactRouter, piercing: false });

const qwikV1 = {
    piercingClassNames: ['qwik-v1'],
    routePatterns: ['/qwik-v1-page/:_*'],
    endpoint: process.env.QWIK_V1_ENDPOINT!,
    forwardFragmentHeaders: ['x-fragment-name'],
    onEndpointFetchError: showNotFound('Qwik'),
};
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v1', ...qwikV1 });
gateway.registerFragment({ fragmentId: 'dev.web-fragments.samples.qwik-v1-no-piercing', ...qwikV1, piercing: false });

// A tiny fragment deployed on its own origin, embedded on the home page via <web-fragment src>.
// PARTY_BUTTON_ENDPOINT can point it to another server, as the samples' tests do.
gateway.registerFragment({
    // the gateway sends everything under /__wf/<fragmentId>/ to the fragment, so it needs no route patterns
    fragmentId: 'dev.web-fragments.demos.fragments.party-button',
    routePatterns: [],
    endpoint: process.env.PARTY_BUTTON_ENDPOINT ?? 'https://party-button.fragments.demos.web-fragments.dev',
});

app.use(getNodeMiddleware(gateway, { mode: 'development' }));


const distPath = path.resolve(process.cwd(), 'dist');

// The pages show which server is running in their header
const SERVER_LABEL = 'Node.js (Connect API) Middleware';

function sendPage(res: ServerResponse, file: string) {
	res.writeHead(200, { 'Content-Type': 'text/html' });
	res.end(fs.readFileSync(path.join(distPath, file), 'utf-8').replace(/__SERVER_LABEL__/g, SERVER_LABEL));
}
console.log('Serving static files from:', distPath);
app.use(serveStatic(distPath, { index: false }));

app.use((req, res, next) => {
  if (req.url === '/' || req.url === '/index.html') {
    sendPage(res, 'index.html');
  } else {
    next();
  }
});

// Serve other pages manually
app.use((req, res, next) => {
  if (req.url!.startsWith('/rr-page')) {
    sendPage(res, 'rr-page.html');
  } else if (req.url!.startsWith('/qwik-v1-page')) {
    sendPage(res, 'qwik-v1-page.html');
  } else {
    next();
  }
});

listen(app, 3006);
