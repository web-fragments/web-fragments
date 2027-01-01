import http from 'node:http';

import { FragmentGateway, FragmentMiddlewareOptions } from 'web-fragments/gateway';
import { createGatewayMiddleware, type GatewayRuntime } from './web';
import { identifyRequestTypeFromHeaders, removeReframedIframeMarker, type FragmentRequestType } from '../request-type';
import { isInFragmentDirectory } from '../../fragment-directory';
import { urlPatternLoader } from '../url-pattern';
import { webToNodeMiddleware, nodeRequestToUrl } from './web-to-node-adapter';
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
	sendRequest: async (request, { wfDecompress, clientSignal }) => {
		const { response, bodyState } = await fetchUndecoded(request, { signal: clientSignal });
		return receiveResponse(response, wfDecompress, bodyState);
	},
	// The app may return a body that is still encoded (an app in this process with compression middleware), or one that
	// fetch() already decoded and that still has the headers of the encoded payload.
	receiveAppResponse: async (response, { wfDecompress, clientSignal }) =>
		receiveResponse(response, wfDecompress, 'unknown', clientSignal),
};

/**
 * Creates middleware for handling fragment-based server-side rendering.
 * @param {FragmentGateway} gateway - The fragment gateway instance.
 * @param {NodeMiddlewareOptions} [options={}] - Optional middleware settings. Without a `mode`, the middleware runs in
 * production mode.
 * @returns {Function} - Connect/Express-style middleware function.
 */
export function getNodeMiddleware(gateway: FragmentGateway, options: NodeMiddlewareOptions = {}) {
	const { recompressHtml = true, ...gatewayOptions } = options;
	const nodeMiddleware = webToNodeMiddleware(createGatewayMiddleware(gateway, gatewayOptions, nodeRuntime), {
		recompressHtml,
	});

	return async (
		nodeRequest: http.IncomingMessage,
		nodeResponse: http.ServerResponse,
		nodeNext: (error?: unknown) => void,
	) => {
		let matchesFragment: boolean;
		let requestType: FragmentRequestType | undefined;
		try {
			// On Node.js 22, wait for the URLPattern polyfill that route patterns are matched with.
			const urlPatternLoading = urlPatternLoader.load();
			if (urlPatternLoading) await urlPatternLoading;

			if (nodeRequest.url) {
				const match = matchNodeRequestToFragment(gateway, nodeRequest);
				matchesFragment = match.matches;
				requestType = match.requestType;
			} else {
				matchesFragment = false;
			}
		} catch (error) {
			// The polyfill isn't installed, or a route pattern is invalid. Express 4 and connect don't handle rejected
			// promises, so a rejection would terminate the process instead of failing the request.
			return nodeNext(error);
		}

		if (!matchesFragment) {
			nodeResponse.setHeader('x-web-fragment-id', '<app-shell>');
			// A fragment's fetch() of the same url goes to the fragment, so a cache must not answer it with this response.
			// See specs/request-routing.md#caching
			if (requestType === 'data') appendVaryWhenHeadIsWritten(nodeResponse, 'x-web-fragment-id');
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

	// the web middleware answers requests for unknown ids with a 404
	if (isInFragmentDirectory(pathname)) return { matches: true, requestType: undefined };
	const headers = {
		get: (name: string) => {
			const value = nodeRequest.headers[name];
			return value === undefined ? null : Array.isArray(value) ? value.join(', ') : value;
		},
	};
	const requestType = identifyRequestTypeFromHeaders(headers, nodeRequest.method ?? 'GET', undefined, search);
	const fragment = gateway.matchRequestToFragment(
		`${pathname}${removeReframedIframeMarker(search)}`,
		requestFragmentId,
		requestType,
	);
	// the web middleware answers a request that names an unknown fragment with a 404
	const unknown = fragment === null && gateway.isUnknownFragmentRequest(pathname, requestFragmentId, requestType);
	return { matches: fragment !== null || unknown, requestType };
}

/**
 * Adds a header name to the `Vary` header of a response that the app writes, also when the app replaces `Vary` with
 * setHeader() or passes it to writeHead(). Node.js writes every head with writeHead(), also an implicit one.
 */
function appendVaryWhenHeadIsWritten(nodeResponse: http.ServerResponse, name: string) {
	const merge = (vary: unknown) => {
		const value = Array.isArray(vary)
			? vary.join(', ')
			: typeof vary === 'string' || typeof vary === 'number'
				? String(vary)
				: '';
		const names = value.split(',').map((part) => part.trim().toLowerCase());
		if (names.includes(name) || names.includes('*')) return value;
		return value.trim() ? `${value}, ${name}` : name;
	};
	const writeHead = nodeResponse.writeHead.bind(nodeResponse) as (...args: unknown[]) => http.ServerResponse;
	nodeResponse.writeHead = function (this: http.ServerResponse, ...args: unknown[]) {
		const headersIndex = args.findIndex((arg) => typeof arg === 'object' && arg !== null);
		const headers = args[headersIndex];
		if (Array.isArray(headers)) {
			// a flat list of names and values
			const index = headers.findIndex((value, i) => i % 2 === 0 && String(value).toLowerCase() === 'vary');
			if (index === -1) this.setHeader('vary', merge(this.getHeader('vary')));
			// a copy, because the app may use the same headers for other responses, or have frozen them
			else args[headersIndex] = headers.with(index + 1, merge(headers[index + 1]));
		} else if (headers) {
			const record = headers as Record<string, unknown>;
			const key = Object.keys(record).find((k) => k.toLowerCase() === 'vary');
			if (key === undefined) this.setHeader('vary', merge(this.getHeader('vary')));
			else args[headersIndex] = { ...record, [key]: merge(record[key]) };
		} else {
			this.setHeader('vary', merge(this.getHeader('vary')));
		}
		return writeHead(...args);
	} as typeof nodeResponse.writeHead;
}
