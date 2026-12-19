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

/** Node.js answers a client's `Expect: 100-continue` itself, so the origin isn't asked again. */
const REQUEST_HEADERS_TO_DROP = [...HOP_BY_HOP_HEADERS, 'expect'];

/** What a Connection header may list, and a `Headers` object accepts. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~\w]+$/;

/** The reason phrases that a `Response` accepts. */
const REASON_PHRASE = /^[\t\x20-\x7e\x80-\xff]*$/;

/** The limits Node.js `fetch()` applies: 10 seconds to connect, and 5 minutes without a byte from the origin. */
export const DEFAULT_TIMEOUTS = { connect: 10_000, idle: 300_000 };

/**
 * Sends a request and resolves with the origin's response as it is: the body isn't decoded, and the headers
 * describe it. Like `fetch()` with `redirect: 'manual'`, it doesn't follow redirects.
 *
 * - The request body is streamed, with its headers.
 * - Repeated response headers such as `Set-Cookie` stay separate.
 * - Cancelling the response body, or aborting the request's signal or the one in the options, aborts the request to the
 *   origin.
 * - The response body is read only as fast as it is consumed. A caller that doesn't need it has to cancel it, or it
 *   holds on to its connection.
 * - A request without a body is sent again once if the origin closed the idle connection that it was sent on.
 * - Rejects if the origin's response can't be a web `Response`, or if the body doesn't match its Content-Length.
 * - Connections are kept alive and reused, through Node's global agents. Those honor `HTTP_PROXY` and friends with
 *   `NODE_USE_ENV_PROXY=1`, like `fetch()` does.
 */
export function fetchUndecoded(
	request: Request,
	{ timeouts = DEFAULT_TIMEOUTS, signal }: { timeouts?: typeof DEFAULT_TIMEOUTS; signal?: AbortSignal } = {},
	isRetry = false,
): Promise<Response> {
	const abortSignal = signal ? AbortSignal.any([request.signal, signal]) : request.signal;
	return new Promise((resolve, reject) => {
		const url = new URL(request.url);
		const isHttps = url.protocol === 'https:';

		const headers: Record<string, string> = {};
		// Headers that the client's Connection header lists are kept: it could list the ones that the gateway added.
		request.headers.forEach((value, name) => {
			if (!REQUEST_HEADERS_TO_DROP.includes(name)) headers[name] = value;
		});
		// The origin finds the end of the request by these headers. If they don't match the body that is sent, it takes
		// a part of this request for the next one on the same connection, which can be another client's.
		if (!request.body) {
			delete headers['content-length'];
		} else if (!('content-length' in headers)) {
			// node doesn't do this by itself for methods that usually have no body, such as DELETE
			headers['transfer-encoding'] = 'chunked';
		}
		// like fetch(), address the origin by its own name
		headers.host = url.host;

		const upstreamRequest = (isHttps ? https : http).request(url, {
			method: request.method,
			headers,
			signal: abortSignal,
		});

		const fail = (reason: string) => upstreamRequest.destroy(new Error(`${reason}: ${request.method} ${url}`));
		let upstreamResponse: http.IncomingMessage | undefined;

		upstreamRequest.on('socket', (socket) => {
			if (socket.connecting) {
				const timer = setTimeout(() => fail('Connecting to the fragment endpoint timed out'), timeouts.connect);
				socket.once(isHttps ? 'secureConnect' : 'connect', () => clearTimeout(timer));
				upstreamRequest.once('close', () => clearTimeout(timer));
			}

			// A timer of our own rather than the socket's timeout: that one fires only once per request, and it has to keep
			// watching while the client is slow to read the body.
			let idleTimer: NodeJS.Timeout | undefined;
			let bytesWritten = socket.bytesWritten;
			const armIdleTimer = () => {
				clearTimeout(idleTimer);
				idleTimer = setTimeout(() => {
					// A body that nobody reads right now isn't the origin's fault: the client may be slow. Nor is a request
					// body that is still being sent. Check again later.
					const sending = socket.bytesWritten !== bytesWritten;
					bytesWritten = socket.bytesWritten;
					if (sending || upstreamResponse?.isPaused()) return armIdleTimer();
					fail('The fragment endpoint timed out');
				}, timeouts.idle);
			};
			// the http parser already reads the socket in flowing mode, so listening for its data doesn't change that
			socket.on('data', armIdleTimer);
			armIdleTimer();
			// the wait for the response starts once the request is sent
			upstreamRequest.once('finish', () => {
				bytesWritten = socket.bytesWritten;
				armIdleTimer();
			});
			// the socket goes back to the agent's pool once the request is done
			upstreamRequest.once('close', () => {
				clearTimeout(idleTimer);
				socket.off('data', armIdleTimer);
			});
		});

		upstreamRequest.on('error', (error: NodeJS.ErrnoException) => {
			// The origin can close an idle connection at the moment it is reused. The origin didn't handle the request then.
			const closedWhileIdle = upstreamRequest.reusedSocket && error.code === 'ECONNRESET' && !upstreamResponse;
			const canRepeat = !request.body && ['GET', 'HEAD'].includes(request.method) && !abortSignal.aborted;
			if (closedWhileIdle && canRepeat && !isRetry) resolve(fetchUndecoded(request, { timeouts, signal }, true));
			else reject(error);
		});
		// for a request that ends without a response or an error, such as one answered with a 101 (Switching Protocols)
		upstreamRequest.on('close', () =>
			reject(new Error(`No response from the fragment endpoint: ${request.method} ${url}`)),
		);

		upstreamRequest.on('response', (response) => {
			upstreamResponse = response;
			try {
				resolve(toWebResponse(response, request.method));
			} catch (error) {
				// an error thrown in an event listener would terminate the process
				reject(error);
				upstreamRequest.destroy();
			}
		});

		if (request.body) {
			stream.pipeline(
				stream.Readable.fromWeb(request.body as streamWeb.ReadableStream<Uint8Array>),
				(body: AsyncIterable<Uint8Array>) => checkLength(body, headers['content-length'], reject),
				upstreamRequest,
				(error) => error && upstreamRequest.destroy(error),
			);
		} else {
			upstreamRequest.end();
		}
	});
}

/**
 * Passes a body on, and throws if it doesn't have the length that its Content-Length header says. Node's own check
 * (`strictContentLength`) throws where nothing can catch it.
 */
async function* checkLength(
	body: AsyncIterable<Uint8Array>,
	contentLength: string | undefined,
	reject: (error: Error) => void,
) {
	const expected = contentLength === undefined ? undefined : Number(contentLength);
	let length = 0;
	const mismatch = () => {
		const error = new Error(`The request body doesn't match its Content-Length of ${contentLength}`);
		// throwing aborts the request, which would be reported as "socket hang up" otherwise
		reject(error);
		return error;
	};
	for await (const chunk of body) {
		length += chunk.byteLength;
		if (expected !== undefined && !(length <= expected)) throw mismatch();
		yield chunk;
	}
	if (expected !== undefined && length !== expected) throw mismatch();
}

/** Throws if the origin's response can't be a web `Response`, for example because of its status. */
function toWebResponse(response: http.IncomingMessage, method: string): Response {
	const headers = new Headers();
	for (let i = 0; i < response.rawHeaders.length; i += 2) {
		headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
	}
	const listed = (headers.get('connection') ?? '').split(',').map((name) => name.trim());
	[...HOP_BY_HOP_HEADERS, ...listed].filter((name) => HEADER_NAME.test(name)).forEach((name) => headers.delete(name));

	const status = response.statusCode!;
	const reason = response.statusMessage ?? '';
	const hasBody = method !== 'HEAD' && ![204, 205, 304].includes(status);
	if (!hasBody) response.resume();

	return new Response(hasBody ? (stream.Readable.toWeb(response) as ReadableStream<Uint8Array>) : null, {
		status,
		statusText: REASON_PHRASE.test(reason) ? reason : '',
		headers,
	});
}
