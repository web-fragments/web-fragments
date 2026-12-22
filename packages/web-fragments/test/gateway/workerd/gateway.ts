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
				urlTagging: 'path',
			});
			middleware = getWebMiddleware(gateway);
		}
		return middleware(request, async () => new Response('host'));
	},
};
