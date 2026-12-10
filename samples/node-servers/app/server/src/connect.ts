import connect from 'connect';
import http from 'http';
import serveStatic from 'serve-static';
import path from 'path';
import fs from 'fs';
import { getNodeMiddleware } from 'web-fragments/gateway/node';
import { FragmentGateway } from 'web-fragments/gateway';

const app = connect();
const PORT = process.env.PORT || 3006;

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
    endpoint: 'http://localhost:3000',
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

app.use(getNodeMiddleware(gateway, { mode: 'development' }));


const distPath = path.resolve(process.cwd(), 'dist');
console.log('Serving static files from:', distPath);
app.use(serveStatic(distPath));

app.use((req, res, next) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(distPath, 'index.html')));
  } else {
    next();
  }
});

// Serve other pages manually
app.use((req, res, next) => {
  if (req.url!.startsWith('/rr-page')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(distPath, 'rr-page.html')));
  } else if (req.url!.startsWith('/qwik-v1-page')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(distPath, 'qwik-v1-page.html')));
  } else {
    next();
  }
});

// Start server
const server = http.createServer(app);
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
