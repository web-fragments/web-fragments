import type { Config, Context } from '@netlify/edge-functions';
import { FragmentGateway, getWebMiddleware } from 'web-fragments/gateway';

const gateway = new FragmentGateway();
gateway.registerFragment({
	fragmentId: 'dev.web-fragments.samples.react-router',
	routes: { navigations: ['/rr-page/:_*'] },
	endpoint: import.meta.env.REACT_ROUTER_ENDPOINT,
});

const middleware = getWebMiddleware(gateway, { mode: 'production' });

export default function (request: Request, context: Context) {
	return middleware(request, (shellRequest = request) => context.next(shellRequest));
}

// The app shell's own assets don't need the gateway.
export const config: Config = { path: '/*', excludedPath: '/assets/*' };
