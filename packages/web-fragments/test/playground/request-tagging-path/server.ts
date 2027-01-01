import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';

/**
 * The servers of the request-tagging-path scenario. The host and each fragment have WebSockets at /updates, Server-Sent Events at
 * /events and a log for beacons at /log, which answer with the name of the server that got the request.
 */

const wss = new WebSocketServer({ noServer: true });
const beacons: Array<{ name: string; body: string }> = [];

/** Accepts a WebSocket, unless it's for another url, such as the one of Vite's hot reload. */
export function handleUpgrade(name: string, request: http.IncomingMessage, socket: Duplex, head: Buffer) {
	if (!new URL(request.url!, 'http://localhost').pathname.endsWith('/updates')) return;
	wss.handleUpgrade(request, socket, head, (ws) => ws.send(JSON.stringify({ name, url: request.url })));
}

/** Answers a request, or returns false if it's for another url. */
export function handleRequest(name: string, request: http.IncomingMessage, response: http.ServerResponse): boolean {
	const { pathname, searchParams } = new URL(request.url!, 'http://localhost');
	switch (pathname) {
		case '/events':
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			response.write(`data: ${JSON.stringify({ name, url: request.url })}\n\n`);
			return true;
		case '/events-moved':
			response.writeHead(302, { Location: '/events' }).end();
			return true;
		case '/log': {
			let body = '';
			request.on('data', (chunk) => (body += chunk));
			request.on('end', () => {
				beacons.push({ name, body });
				response.writeHead(204).end();
			});
			return true;
		}
		case '/received-beacons': {
			const names = beacons.filter(({ body }) => body === searchParams.get('body')).map(({ name }) => name);
			response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(names));
			return true;
		}
	}
	return false;
}

/** Starts a fragment's own server, which also serves its fragment.html, and returns its origin. */
export async function startFragmentServer(name: string, playgroundServer: { once: http.Server['once'] }) {
	const server = http.createServer((request, response) => {
		// a gateway in a Service Worker reaches this server from the page's origin
		response.setHeader('Access-Control-Allow-Origin', request.headers.origin ?? '*');
		// browsers send beacons with credentials, so one with JSON needs this
		response.setHeader('Access-Control-Allow-Credentials', 'true');
		response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '');
		if (request.method === 'OPTIONS') return response.writeHead(204).end();
		// an endpoint function can send requests to this path
		request.url = request.url!.replace(/^\/base\//, '/');
		if (handleRequest(name, request, response)) return;
		response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		fs.createReadStream(path.join(import.meta.dirname, '..', name, 'fragment.html')).pipe(response);
	});
	server.on('upgrade', (request, socket, head) => handleUpgrade(name, request, socket, head));
	await once(server.listen(0, '127.0.0.1'), 'listening');
	playgroundServer.once('close', () => server.close());
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
