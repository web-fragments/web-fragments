// A local stand-in for the party button fragment (https://github.com/web-fragments/party-button-fragment), so the
// samples' tests don't depend on its deployment at https://party-button.fragments.demos.web-fragments.dev.
//
// Like the real fragment, it renders a button, and an external module script adds the click listener on
// DOMContentLoaded. The server delays that script, so the tests catch a fragment that dispatches DOMContentLoaded
// before its module scripts have run. A click draws on a canvas that the script adds to the fragment's body, where
// the real fragment's confetti library draws its confetti.
//
// It listens on port 0 and prints its URL, so it runs next to other test runs.

import { createServer } from 'node:http';

const base = '/__wf/dev.web-fragments.demos.fragments.party-button/';
const scriptDelay = 300;

const html = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<title>Web Fragment Party Button!</title>
		<script type="module" src="${base}party.js"></script>
	</head>
	<body>
		<button>🎉 Let's party! 🥳</button>
	</body>
</html>
`;

const script = `document.addEventListener('DOMContentLoaded', () => {
	document.querySelector('button').addEventListener('click', () => {
		const canvas = document.createElement('canvas');
		canvas.style.cssText = 'position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none';
		document.body.appendChild(canvas);
		const context = canvas.getContext('2d');
		for (let i = 0; i < 100; i++) {
			context.fillStyle = ['#006ce9', '#ac7ff4', '#18b6f6', '#713fc2'][i % 4];
			context.fillRect(Math.random() * canvas.width, Math.random() * canvas.height, 4, 4);
		}
		setTimeout(() => canvas.remove(), 2000);
	});
});
`;

const server = createServer((request, response) => {
	const { pathname } = new URL(request.url, 'http://localhost');
	if (pathname === base || pathname === '/') {
		response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
		response.end(html);
	} else if (pathname === `${base}party.js`) {
		setTimeout(() => {
			response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
			response.end(script);
		}, scriptDelay);
	} else {
		response.writeHead(404, { 'content-type': 'text/plain' });
		response.end('Not found');
	}
});

server.listen(0, 'localhost', () => {
	console.log(`Party button fragment running at http://localhost:${server.address().port}/`);
});
