import http from 'node:http';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { getWebMiddleware } from './web';
import { removeReframedIframeMarker } from '../request-type';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - Connect/Express-style middleware function.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: FragmentMiddlewareOptions = {}) {
	const webMiddleware = getWebMiddleware(gateway, options);

	return async (nodeRequest: http.IncomingMessage, nodeResponse: http.ServerResponse, nodeNext: () => void) => {
		if (!(nodeRequest.url && matchNodeRequestToFragment(gateway, nodeRequest))) {
			nodeResponse.setHeader('x-web-fragment-id', '<app-shell>');
			return nodeNext();
		}

		return webToNodeMiddleware(webMiddleware)(nodeRequest, nodeResponse, nodeNext);
	};
}

/**
 * Matches a request the same way as the web middleware does, so that both agree on which requests a fragment serves.
 */
function matchNodeRequestToFragment(gateway: FragmentGateway, nodeRequest: http.IncomingMessage) {
	const { pathname, search } = nodeRequestToUrl(nodeRequest);
	const fragmentIdHeader = nodeRequest.headers['x-web-fragment-id'];
	const requestFragmentId = Array.isArray(fragmentIdHeader) ? fragmentIdHeader[0] : fragmentIdHeader;

	return gateway.matchRequestToFragment(`${pathname}${removeReframedIframeMarker(search)}`, requestFragmentId);
}
