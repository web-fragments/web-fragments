import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';
import { env } from 'cloudflare:workers';
import { timeLeft } from '../countdown';

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'chat',
	routePatterns: ['/'],
	// A service binding to the chat's own Worker, see wrangler.jsonc. new WebSocket('/live') in the chat reaches it, and not
	// the shop's socket below.
	endpoint: (request, init) => env.CHAT.fetch(new Request(request, init)),
});

const webFragments = getWebMiddleware(gateway);

export default {
	fetch(request: Request): Promise<Response> {
		return webFragments(request, async (shopRequest = request) => {
			const { pathname } = new URL(shopRequest.url);
			if (pathname === '/live' && shopRequest.headers.get('upgrade') === 'websocket') return sendCountdown();
			return env.ASSETS.fetch(shopRequest);
		});
	},
};

/** The shop's own WebSocket. */
function sendCountdown(): Response {
	const { 0: client, 1: server } = new WebSocketPair();
	server.accept();
	server.send(timeLeft());
	const timer = setInterval(() => server.send(timeLeft()), 1000);
	server.addEventListener('close', () => clearInterval(timer));
	return new Response(null, { status: 101, webSocket: client } as ResponseInit);
}
