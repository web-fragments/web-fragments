import { FragmentGateway, getWebMiddleware } from '../../../src/gateway';

interface Env {
	CART: { fetch: typeof fetch };
}

let middleware: ReturnType<typeof getWebMiddleware> | undefined;

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		if (!middleware) {
			const gateway = new FragmentGateway();
			gateway.registerFragment({
				fragmentId: 'cart',
				routePatterns: ['/cart/:_*'],
				// a service binding to the fragment's own Worker
				endpoint: (request, init) => env.CART.fetch(new Request(request, init)),
			});
			gateway.registerFragment({
				fragmentId: 'returns-origin',
				routePatterns: ['/returns-origin/:_*'],
				endpoint: () => 'https://cart.example.com',
			});
			gateway.registerFragment({
				fragmentId: 'builds-request',
				routePatterns: ['/builds-request/:_*'],
				// without the headers of the request, which a handshake needs
				endpoint: ({ url }) => new Request(new URL('/base' + new URL(url).pathname, 'https://cart.example.com')),
			});
			// wrangler's test harness can't open WebSockets over the network, so cart.example.com is the fragment's Worker
			globalThis.fetch = (request, init) => env.CART.fetch(new Request(request, init));
			middleware = getWebMiddleware(gateway);
		}
		return middleware(request, async () => new Response('host'));
	},
};
