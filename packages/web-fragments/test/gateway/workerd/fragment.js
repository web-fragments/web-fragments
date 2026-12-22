import { DurableObject } from 'cloudflare:workers';

/** Keeps the fragment's WebSockets, as Cloudflare recommends. */
export class Room extends DurableObject {
	fetch(request) {
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server, ['v1']);
		const { pathname, search } = new URL(request.url);
		server.send(JSON.stringify({ name: 'cart', url: pathname + search, mode: request.headers.get('x-fragment-mode') }));
		return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': 'v1' } });
	}

	webSocketMessage(ws, message) {
		if (message === 'close me') ws.close(4001, 'bye');
		else ws.send(message);
	}
}

export default {
	fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname === '/redirect') return new Response(null, { status: 302, headers: { location: '/moved' } });
		if (request.headers.get('upgrade') === 'websocket') return env.ROOM.getByName('lobby').fetch(request);
		return Response.json({ name: 'cart', url: pathname });
	},
};
