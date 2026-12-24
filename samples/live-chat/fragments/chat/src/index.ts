import { DurableObject } from 'cloudflare:workers';
import page from './chat.html';

interface Env {
	CHAT_ROOM: DurableObjectNamespace<ChatRoom>;
}

/** Keeps the visitors' WebSockets, and sends every message to all of them. */
export class ChatRoom extends DurableObject<Env> {
	fetch(): Response {
		const { 0: client, 1: server } = new WebSocketPair();
		// lets the Durable Object leave memory while nobody writes, without closing the sockets
		this.ctx.acceptWebSocket(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(_sender: WebSocket, message: string | ArrayBuffer) {
		if (typeof message !== 'string' || message.length > 500) return;
		for (const socket of this.ctx.getWebSockets()) socket.send(message);
	}
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname === '/live' && request.headers.get('upgrade') === 'websocket') {
			if (!isSameOrigin(request)) return new Response('Forbidden', { status: 403 });
			return env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName('questions')).fetch(request);
		}
		if (pathname !== '/') return new Response('Not found', { status: 404 });
		return new Response(page, { headers: { 'content-type': 'text/html;charset=UTF-8' } });
	},
} satisfies ExportedHandler<Env>;

/**
 * Browsers let any website open a WebSocket to any server, with the visitor's cookies. So check that the page that opened
 * this one is on the same host: the shop's, which the gateway sends in X-Forwarded-Host, or the chat's own.
 */
function isSameOrigin(request: Request): boolean {
	const origin = request.headers.get('origin') ?? '';
	const host = request.headers.get('x-forwarded-host') ?? new URL(request.url).host;
	return origin === `http://${host}` || origin === `https://${host}`;
}
