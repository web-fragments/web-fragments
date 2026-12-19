import http from 'node:http';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { createGatewayMiddleware, type DecodeIntent, type GatewayRuntime } from './web';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';
import { narrowAcceptEncoding, receiveResponse } from './node-encoding';
import { fetchUndecoded } from './node-fetch';

/**
 * The options of `getNodeMiddleware()`.
 */
export interface NodeMiddlewareOptions extends FragmentMiddlewareOptions {
	/**
	 * Whether the gateway encodes html that it had to decode in order to rewrite it. Defaults to `true`.
	 *
	 * To pierce a fragment into the app shell, or to serve a fragment's html for a soft navigation, the gateway decodes
	 * html that arrives compressed. By default it then sends the rewritten html in the encoding it arrived in, so that
	 * it doesn't reach the client bigger than it would without the gateway. Html that arrives uncompressed is never
	 * compressed by the gateway.
	 *
	 * Set it to `false` if compression in front of the gateway (compression middleware, a reverse proxy or a CDN) does
	 * a better job. Rewritten html then leaves the gateway uncompressed.
	 *
	 * @example
	 * app.use(compression());
	 * app.use(getNodeMiddleware(gateway, { reEncodeHtml: false }));
	 */
	reEncodeHtml?: boolean;
}

/**
 * On Node.js nothing decodes a response on the way into the gateway, and `fetch()` decodes every one of them, with no
 * way to opt out. So the Node.js middleware fetches from URL endpoints itself, without decoding, and acts on the
 * gateway's intent for everything the gateway receives: it asks only for encodings it can decode when the gateway is
 * going to rewrite the response, and then decodes it. See ./node-encoding.ts
 */
const nodeRuntime: GatewayRuntime = {
	createEndpointFetcher({ endpoint }) {
		if (typeof endpoint === 'function') {
			// The function may return a body that is still encoded (an app in this process with compression middleware),
			// or one that fetch() already decoded and that still has the headers of the encoded payload.
			return async (request, intent) =>
				receiveResponse(
					await endpoint(forIntent(request, intent), { redirect: 'manual' }),
					intent?.wfDecode,
					'unknown',
				);
		}
		return async (request, intent) =>
			receiveResponse(await fetchUndecoded(forIntent(request, intent)), intent?.wfDecode, 'encoded');
	},
	receiveFallbackResponse: (response, intent) => receiveResponse(response, intent.wfDecode, 'unknown'),
};

/** Asks only for encodings that can be decoded here when the gateway is going to rewrite the response. */
function forIntent(request: Request, intent?: DecodeIntent): Request {
	if (intent?.wfDecode) {
		request.headers.set('accept-encoding', narrowAcceptEncoding(request.headers.get('accept-encoding')));
	}
	return request;
}

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {NodeMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - Connect/Express-style middleware function.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: NodeMiddlewareOptions = {}) {
	const { reEncodeHtml = true, ...gatewayOptions } = options;
	const nodeMiddleware = webToNodeMiddleware(createGatewayMiddleware(gateway, gatewayOptions, nodeRuntime), {
		reEncodeHtml,
	});

	return async (nodeRequest: http.IncomingMessage, nodeResponse: http.ServerResponse, nodeNext: () => void) => {
		if (!(nodeRequest.url && matchNodeRequestToFragment(gateway, nodeRequest))) {
			nodeResponse.setHeader('x-web-fragment-id', '<app-shell>');
			return nodeNext();
		}

		return nodeMiddleware(nodeRequest, nodeResponse, nodeNext);
	};
}

/**
 * Matches a request the same way as the web middleware does, so that both agree on which requests a fragment serves.
 */
function matchNodeRequestToFragment(gateway: FragmentGateway, nodeRequest: http.IncomingMessage) {
	const { pathname, search } = nodeRequestToUrl(nodeRequest);
	const fragmentIdHeader = nodeRequest.headers['x-web-fragment-id'];
	const requestFragmentId = Array.isArray(fragmentIdHeader) ? fragmentIdHeader[0] : fragmentIdHeader;

	return gateway.matchRequestToFragment(`${pathname}${search}`, requestFragmentId);
}
