import http from 'node:http';
import type { Duplex } from 'node:stream';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { getWebMiddleware } from './web';
import { urlPatternLoader } from '../url-pattern';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';
import { tunnelHandshake } from './node-upgrade';
import { parseUrlTag } from '../../url-tag';

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - Connect/Express-style middleware function, with an `upgrade()` method for WebSockets.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: FragmentMiddlewareOptions = {}) {
	const webMiddleware = getWebMiddleware(gateway, options);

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

		return webToNodeMiddleware(webMiddleware)(nodeRequest, nodeResponse, nodeNext);
	};

	return Object.assign(middleware, {
		/**
		 * Connects a WebSocket of a fragment to the fragment's endpoint. Call it first in the server's `'upgrade'` listener:
		 * Node.js doesn't pass WebSocket handshakes to middleware.
		 *
		 * It takes the handshakes that name a fragment in their url: those of fragments with the `urlTagging` option, and
		 * those to `/__wf/<fragmentId>/`.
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

	return parseUrlTag(url) || gateway.matchRequestToFragment(`${url.pathname}${url.search}`, requestFragmentId);
}
