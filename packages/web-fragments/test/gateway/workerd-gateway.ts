/** The Worker that workerd.spec.ts runs: a gateway in front of an app shell and a fragment on the same test server. */
import { FragmentGateway, getWebMiddleware } from '../../src/gateway';

export default {
	fetch(request: Request, env: { ORIGIN: string }) {
		const gateway = new FragmentGateway();
		gateway.registerFragment({
			fragmentId: 'test.url',
			routes: { navigations: ['/url/:_*'], assets: ['/url/:_*'] },
			endpoint: env.ORIGIN,
		});
		gateway.registerFragment({
			fragmentId: 'test.function',
			routes: { navigations: ['/function/:_*'], assets: ['/function/:_*'] },
			endpoint: ((request: Request) => fetch(env.ORIGIN + new URL(request.url).pathname, request)) as typeof fetch,
		});

		return getWebMiddleware(gateway, { mode: 'production' })(request, () => fetch(`${env.ORIGIN}/app-shell`, request));
	},
};
