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

// Register fragments
gateway.registerFragment({
    fragmentId: 'react-router',
    piercingClassNames: ['react-router'],
    routePatterns: ['/rr-page/:_*', '/_fragment/react-router/:_*'],
    endpoint: process.env.REACT_ROUTER_ENDPOINT!,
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
    endpoint: process.env.QWIK_V1_ENDPOINT!,
    forwardFragmentHeaders: ['x-fragment-name'],
    onSsrFetchError: () => ({
        response: new Response('<p>Qwik fragment not found</p>', {
            headers: { 'content-type': 'text/html' },
        }),
    }),
});

// A tiny fragment deployed on its own origin, embedded on the home page via <web-fragment src>.
// PARTY_BUTTON_ENDPOINT can point it to another server, as the samples' tests do.
gateway.registerFragment({
    fragmentId: 'party-button',
    routePatterns: ['/__wf/dev.web-fragments.demos.fragments.party-button/:_*'],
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
