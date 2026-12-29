import http from 'node:http';
import type { Duplex } from 'node:stream';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { createGatewayMiddleware, type GatewayRuntime } from './web';
import { removeReframedIframeMarker } from '../request-type';
import { isInFragmentDirectory } from '../../fragment-directory';
import { urlPatternLoader } from '../url-pattern';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';
import { tunnelHandshake } from './node-upgrade';
import { parseRequestTag } from '../../request-tag';
import { narrowAcceptEncoding, receiveResponse } from './node-encoding';
import { fetchUndecoded } from './node-fetch';

/**
 * The options of `getNodeMiddleware()`.
 */
export interface NodeMiddlewareOptions extends FragmentMiddlewareOptions {
	/**
	 * Whether the gateway compresses html again that it had to decompress in order to rewrite it. Defaults to `true`.
	 *
	 * To pierce a fragment into the app shell, or to serve a fragment's html for a soft navigation, the gateway decodes
	 * html that arrives compressed. By default it then sends the rewritten html in the encoding it arrived in, so that
	 * it doesn't reach the client uncompressed. It compresses as the html streams, flushing as it goes, and br at a low,
	 * fast quality, so the html can come out somewhat bigger than the app's own compression made it. Html that arrives
	 * uncompressed is never compressed by the gateway.
	 *
	 * Set it to `false` if compression in front of the gateway (compression middleware, a reverse proxy or a CDN) does
	 * a better job. Rewritten html then leaves the gateway uncompressed.
	 *
	 * @example
	 * app.use(compression());
	 * app.use(getNodeMiddleware(gateway, { recompressHtml: false }));
	 */
	recompressHtml?: boolean;
}

/**
 * On Node.js nothing decodes a response on the way into the gateway, and `fetch()` decodes every one of them, with no
 * way to opt out. So the Node.js middleware sends requests to the fragments' servers itself, without decoding, and acts
 * on the gateway's intent for everything the gateway receives: it asks only for encodings it can decode when the gateway
 * is going to rewrite the response, and then decodes it. See ./node-encoding.ts
 */
const nodeRuntime: GatewayRuntime = {
	prepareRequest(request, { wfDecompress }) {
		const acceptEncoding = wfDecompress ? narrowAcceptEncoding(request.headers.get('accept-encoding')) : null;
		if (acceptEncoding !== null) request.headers.set('accept-encoding', acceptEncoding);
	},
	// fetchUndecoded() never follows redirects, which is what the gateway asks for on Node.js
	sendRequest: async (request, { wfDecompress, clientSignal }) =>
		receiveResponse(await fetchUndecoded(request, { signal: clientSignal }), wfDecompress, 'encoded'),
	// The app may return a body that is still encoded (an app in this process with compression middleware), or one that
	// fetch() already decoded and that still has the headers of the encoded payload.
	receiveAppResponse: async (response, { wfDecompress }) => receiveResponse(response, wfDecompress, 'unknown'),
};

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {NodeMiddlewareOptions} [options={}] - Optional middleware settings. Without a `mode`, the middleware runs in
 * production mode.
 * @returns {Function} - Connect/Express-style middleware function, with an `upgrade()` method for WebSockets.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: NodeMiddlewareOptions = {}) {
	const { recompressHtml = true, ...gatewayOptions } = options;
	const nodeMiddleware = webToNodeMiddleware(createGatewayMiddleware(gateway, gatewayOptions, nodeRuntime), {
		recompressHtml,
	});

	const middleware = async (
		nodeRequest: http.IncomingMessage,
		nodeResponse: http.ServerResponse,
		nodeNext: (error?: unknown) => void,
	) => {
		let matchesFragment: boolean;
		try {
			// On Node.js 22, wait for the URLPattern polyfill that route patterns are matched with.
			const urlPatternLoading = urlPatternLoader.load();
			if (urlPatternLoading) await urlPatternLoading;

			matchesFragment = Boolean(nodeRequest.url && isGatewayRequest(gateway, nodeRequest));
		} catch (error) {
			// The polyfill isn't installed, or a route pattern is invalid. Express 4 and connect don't handle rejected
			// promises, so a rejection would terminate the process instead of failing the request.
			return nodeNext(error);
		}

		if (!matchesFragment) {
			nodeResponse.setHeader('x-web-fragment-id', '<app-shell>');
			return nodeNext();
		}

		return nodeMiddleware(nodeRequest, nodeResponse, nodeNext);
	};

	return Object.assign(middleware, {
		/**
		 * Connects a WebSocket of a fragment to the fragment's endpoint. Call it first in the server's `'upgrade'` listener:
		 * Node.js doesn't pass WebSocket handshakes to middleware.
		 *
		 * It takes the handshakes that name a fragment in their url: `<web-fragment>` adds the id to those of a fragment, see
		 * `requestTagging` in the fragment's config, and those to `/__wf/<fragmentId>/` already have it.
		 *
		 * @example
		 * ```ts
		 * const webFragments = getNodeMiddleware(gateway);
		 * app.use(webFragments);
		 *
		 * const server = http.createServer(app);
		 * server.on('upgrade', (request, socket, head) => {
		 * 	if (webFragments.upgrade(request, socket, head)) return;
		 * 	socket.destroy(); // or let the app's own WebSocket server handle it
		 * });
		 * ```
		 *
		 * @returns true if the gateway handles the handshake, also when it fails. If false, the app has to handle the
		 * handshake or close the socket, otherwise the browser waits for an answer.
		 */
		upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
			return tunnelHandshake(gateway, options, request, socket, head);
		},
	});
}

/**
 * Whether the web middleware has to handle a request, because a fragment serves it or because its url names a fragment.
 * Matches it the same way as the web middleware does, so that both agree.
 */
function isGatewayRequest(gateway: FragmentGateway, nodeRequest: http.IncomingMessage) {
	const url = nodeRequestToUrl(nodeRequest);
	const fragmentIdHeader = nodeRequest.headers['x-web-fragment-id'];
	const requestFragmentId = Array.isArray(fragmentIdHeader) ? fragmentIdHeader[0] : fragmentIdHeader;

	// the web middleware answers requests for unknown ids with a 404
	if (isInFragmentDirectory(url.pathname) || parseRequestTag(url)) return true;
	return gateway.matchRequestToFragment(`${url.pathname}${removeReframedIframeMarker(url.search)}`, requestFragmentId);
}
