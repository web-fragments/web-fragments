import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { FragmentGateway } from 'web-fragments/gateway';
import { getNodeMiddleware } from 'web-fragments/gateway/node';
import { WebSocketServer } from 'ws';
import { timeLeft } from '../countdown';

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'chat',
	routePatterns: ['/'],
	endpoint: process.env.CHAT_ENDPOINT ?? 'http://localhost:8788',
	// new WebSocket('/live') in the chat reaches the chat's server, and not the shop's socket below
	urlTagging: 'path',
});

const webFragments = getNodeMiddleware(gateway);

const app = express();
app.use(webFragments);
app.use(express.static('dist'));

const server = http.createServer(
	// Without this, Node.js also passes other upgrades to the listener below, such as a request that offers HTTP/2, and
	// closing their sockets would fail a request that the app can answer. Older Node.js versions ignore the option.
	{ shouldUpgradeCallback: (request: http.IncomingMessage) => request.headers.upgrade?.toLowerCase() === 'websocket' } as http.ServerOptions,
	app,
);

// The shop's own WebSocket
const shopSockets = new WebSocketServer({ noServer: true, path: '/live' });
shopSockets.on('connection', (socket) => {
	socket.send(timeLeft());
	const timer = setInterval(() => socket.send(timeLeft()), 1000);
	socket.on('close', () => clearInterval(timer));
});

// Node.js doesn't pass WebSocket handshakes to the app's middleware, so also not to authentication or rate limits
server.on('upgrade', (request, socket, head) => {
	if (webFragments.upgrade(request, socket, head)) return;
	if (shopSockets.shouldHandle(request)) {
		shopSockets.handleUpgrade(request, socket, head, (ws) => shopSockets.emit('connection', ws, request));
		return;
	}
	socket.destroy();
});

server.listen(Number(process.env.PORT ?? 3007), () => {
	console.log(`Server running at http://localhost:${(server.address() as AddressInfo).port}`);
});
