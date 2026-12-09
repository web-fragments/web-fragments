import http from 'node:http';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { getWebMiddleware } from './web';
import { removeReframedIframeMarker } from '../request-type';
import { urlPatternLoader } from '../url-pattern';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {FragmentMiddlewareOptions} [options={}] - Optional middleware settings.
 * @returns {Function} - Connect/Express-style middleware function.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: FragmentMiddlewareOptions = {}) {
	const webMiddleware = getWebMiddleware(gateway, options);

	return async (
		nodeRequest: http.IncomingMessage,
		nodeResponse: http.ServerResponse,
		nodeNext: (error?: unknown) => void,
	) => {
		let matchesFragment: boolean;
		try {
			// On Node.js 22, wait for the URLPattern polyfill that route patterns are matched with.
			const urlPatternLoading = urlPatternLoader.load();
			if (urlPatternLoading) await urlPatternLoading;

			matchesFragment = Boolean(nodeRequest.url && matchNodeRequestToFragment(gateway, nodeRequest));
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
