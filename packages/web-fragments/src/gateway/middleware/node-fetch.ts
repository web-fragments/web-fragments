/**
 * The HTTP client behind a fragment's URL endpoint on Node.js.
 *
 * Node.js `fetch()` always decodes the response body and keeps the headers of the encoded payload, with no way to
 * opt out. The gateway passes most responses through, so it needs the origin's bytes with headers that match them.
 * `node:http` gives it exactly that, and this module owns the few things `fetch()` otherwise does on the way.
 */

import http from 'node:http';
import https from 'node:https';
import stream from 'node:stream';
import type streamWeb from 'node:stream/web';

/**
 * Headers that describe one connection, not the message. They aren't forwarded in either direction.
 * https://www.rfc-editor.org/rfc/rfc9110#name-connection
 */
const HOP_BY_HOP_HEADERS = [
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'proxy-connection',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
];

/** The limits Node.js `fetch()` applies: 10 seconds to connect, and 5 minutes without a byte from the origin. */
export const DEFAULT_TIMEOUTS = { connect: 10_000, idle: 300_000 };

/**
 * Sends a request and resolves with the origin's response as it is: the body isn't decoded, and the headers
 * describe it. Like `fetch()` with `redirect: 'manual'`, it doesn't follow redirects.
 *
 * - The request body is streamed, with its headers.
 * - Repeated response headers such as `Set-Cookie` stay separate.
 * - Cancelling the response body, or aborting the request's signal, aborts the request to the origin.
 * - The response body is read only as fast as it is consumed.
 * - Connections are kept alive and reused, through Node's global agents. Those honor `HTTP_PROXY` and friends with
 *   `NODE_USE_ENV_PROXY=1`, like `fetch()` does.
 */
export function fetchUndecoded(request: Request, timeouts = DEFAULT_TIMEOUTS): Promise<Response> {
	return new Promise((resolve, reject) => {
		const url = new URL(request.url);
		const isHttps = url.protocol === 'https:';

		const headers: Record<string, string> = {};
		request.headers.forEach((value, name) => (headers[name] = value));
		removeHopByHopHeaders(request.headers.get('connection'), (name) => delete headers[name]);
		// like fetch(), address the origin by its own name
		headers.host = url.host;

		const upstreamRequest = (isHttps ? https : http).request(url, {
			method: request.method,
			headers,
			signal: request.signal,
		});

		const fail = (reason: string) => upstreamRequest.destroy(new Error(`${reason}: ${request.method} ${url}`));
		let upstreamResponse: http.IncomingMessage | undefined;

		upstreamRequest.on('socket', (socket) => {
			if (!socket.connecting) return;
			const timer = setTimeout(() => fail('Connecting to the fragment endpoint timed out'), timeouts.connect);
			socket.once(isHttps ? 'secureConnect' : 'connect', () => clearTimeout(timer));
			upstreamRequest.once('close', () => clearTimeout(timer));
		});

		upstreamRequest.setTimeout(timeouts.idle, () => {
			// A body that nobody reads right now isn't the origin's fault: the client may be slow. Check again later.
			if (upstreamResponse?.isPaused()) return upstreamRequest.setTimeout(timeouts.idle);
			fail('The fragment endpoint timed out');
		});

		upstreamRequest.on('error', reject);

		upstreamRequest.on('response', (response) => {
			upstreamResponse = response;

			const responseHeaders = new Headers();
			for (let i = 0; i < response.rawHeaders.length; i += 2) {
				responseHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
			}
			removeHopByHopHeaders(responseHeaders.get('connection'), (name) => responseHeaders.delete(name));

			const status = response.statusCode!;
			const hasBody = request.method !== 'HEAD' && ![204, 205, 304].includes(status);
			if (!hasBody) response.resume();

			resolve(
				new Response(hasBody ? (stream.Readable.toWeb(response) as ReadableStream<Uint8Array>) : null, {
					status,
					statusText: response.statusMessage,
					headers: responseHeaders,
				}),
			);
		});

		if (request.body) {
			stream.pipeline(
				stream.Readable.fromWeb(request.body as streamWeb.ReadableStream<Uint8Array>),
				upstreamRequest,
				(error) => error && upstreamRequest.destroy(error),
			);
		} else {
			upstreamRequest.end();
		}
	});
}

/** Removes the hop-by-hop headers, and the ones that the Connection header lists. */
function removeHopByHopHeaders(connection: string | null, remove: (name: string) => void) {
	const listed = (connection ?? '').split(',').map((name) => name.trim().toLowerCase());
	[...HOP_BY_HOP_HEADERS, ...listed].filter(Boolean).forEach(remove);
}
