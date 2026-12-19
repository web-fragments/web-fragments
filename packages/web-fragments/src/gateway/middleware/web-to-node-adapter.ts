import stream from 'node:stream';
import streamWeb from 'node:stream/web';
import http from 'node:http';
import { EventEmitter } from 'node:events';

import type { DecodeIntent } from './web';
import {
	DECODED_ENCODING_HEADER,
	acceptsEncoding,
	createEncoder,
	narrowAcceptEncoding,
	receiveResponse,
} from './node-encoding';

/** The methods of a response that add and remove event listeners. */
const LISTENER_METHODS = [
	'on',
	'addListener',
	'once',
	'prependListener',
	'prependOnceListener',
	'off',
	'removeListener',
] as const;

/** An app shell answered a request for html the gateway rewrites in an encoding that can't be decoded. */
class UndecodableAppShellError extends Error {}

/**
 * Converts a web-style middleware to a node-style middleware.
 *
 * This function enables web-style middlewares to be used in Node.js HTTP servers like express, connect, etc.
 *
 * The implementation is lazy and stream-based to avoid unnecessary buffering of request/response bodies.
 *
 * See `./web-to-node-adapter.png` for a visual representation of the data flow.
 * The original drawing is at https://www.tldraw.com/f/-759LrWk9uMRXIQYg9Nth?d=v-539.-420.4188.2805.page
 *
 * The web middleware's `next()` takes the gateway's intent: with `wfDecode: true` the app shell is asked only for
 * encodings that can be decoded here, and its response is decoded. On the way out, a response that was decoded for the
 * gateway to rewrite is encoded again, unless `reEncodeHtml` is false.
 *
 * @param webMiddleware The middleware to adapt.
 * @returns The resulting node-style middleware.
 */
export function webToNodeMiddleware(
	webMiddleware: (
		req: Request,
		next: (request?: Request, intent?: DecodeIntent) => Promise<Response>,
	) => Promise<Response>,
	{ reEncodeHtml = true }: { reEncodeHtml?: boolean } = {},
) {
	return async function nodeMiddleware(
		nodeRequest: http.IncomingMessage,
		nodeResponse: http.ServerResponse,
		nodeNext: () => void,
	) {
		const webRequest = nodeRequestToWebRequest(nodeRequest);
		// what the client accepts, before the header is narrowed for the app shell
		const clientAcceptEncoding = webRequest.headers.get('accept-encoding');

		let callNodeNextResolve: () => void;
		const callNodeNextPromise = new Promise<void>((res) => {
			callNodeNextResolve = res;
		});

		const { originResponsePromise, sendResponse } = nodeToWebResponse(nodeResponse, nodeNext, callNodeNextPromise);
		const webNext = function webNodeCompatNext(request?: Request, intent?: DecodeIntent): Promise<Response> {
			const appShellHeaders = new Headers(request?.headers ?? webRequest.headers);
			// The gateway is going to rewrite the app shell's html, so ask the app shell only for encodings that can be
			// decoded here.
			if (intent?.wfDecode) appShellHeaders.set('accept-encoding', narrowAcceptEncoding(clientAcceptEncoding));
			// The app shell runs in this process, so there is no request to send: the node middlewares that follow read the
			// node request. Give it the headers of the request for the app shell.
			applyRequestHeaderChanges(nodeRequest, webRequest.headers, appShellHeaders);

			// send a signal that we want the nodeNext fn to be called
			callNodeNextResolve();

			if (!intent?.wfDecode) return originResponsePromise;

			return originResponsePromise.then((appShellResponse) => {
				// The app shell has decided on its response by now. Middleware mounted in front of the gateway shares the node
				// request, and looks at it only when the response is sent (compression middleware does), so give it back
				// what the client sent.
				const clientHeaders = new Headers(appShellHeaders);
				if (clientAcceptEncoding === null) clientHeaders.delete('accept-encoding');
				else clientHeaders.set('accept-encoding', clientAcceptEncoding);
				applyRequestHeaderChanges(nodeRequest, appShellHeaders, clientHeaders);

				// what the app shell wrote is what its headers say
				return receiveResponse(appShellResponse, true, 'encoded').catch((error) => {
					throw new UndecodableAppShellError(error.message, { cause: error });
				});
			});
		};

		let processedWebResponse: Response;
		try {
			processedWebResponse = await webMiddleware(webRequest, webNext);
		} catch (error) {
			if (!(error instanceof UndecodableAppShellError)) throw error;
			// The app shell ignored the Accept-Encoding it was sent. Passing its page through unpierced would move the
			// failure to the client, where it is certain and harder to diagnose.
			console.error(
				`WF Gateway: can't pierce a fragment into the app shell's response to ${nodeRequest.method} ${nodeRequest.url}: ` +
					`${error.message}. The app shell was asked for "${narrowAcceptEncoding(clientAcceptEncoding)}".`,
			);
			processedWebResponse = new Response('WF Gateway: Bad Gateway', {
				status: 502,
				headers: { 'content-type': 'text/plain' },
			});
		}
		sendResponse(processedWebResponse, reEncodeHtml ? clientAcceptEncoding : undefined);
	};
}

/**
 * Applies the header changes between two web requests' headers to a node request, in both `headers` and `rawHeaders`,
 * so that the node middlewares that follow see them. Headers that didn't change are left as node parsed them.
 */
function applyRequestHeaderChanges(nodeReq: http.IncomingMessage, originalHeaders: Headers, headers: Headers) {
	const changed = new Set<string>();
	originalHeaders.forEach((_, name) => {
		if (!headers.has(name)) changed.add(name);
	});
	headers.forEach((value, name) => {
		if (originalHeaders.get(name) !== value) changed.add(name);
	});

	if (!changed.size) return;

	for (const name of changed) {
		if (headers.has(name)) {
			nodeReq.headers[name] = headers.get(name)!;
		} else {
			delete nodeReq.headers[name];
		}
	}

	const rawHeaders: string[] = [];
	for (let i = 0; i < nodeReq.rawHeaders.length; i += 2) {
		if (!changed.has(nodeReq.rawHeaders[i].toLowerCase())) {
			rawHeaders.push(nodeReq.rawHeaders[i], nodeReq.rawHeaders[i + 1]);
		}
	}
	for (const name of changed) {
		if (headers.has(name)) rawHeaders.push(name, headers.get(name)!);
	}
	nodeReq.rawHeaders = rawHeaders;
}

interface RequestInitWithDuplex extends RequestInit {
	duplex?: 'half';
}

/**
 * Wraps the body of a node request in a web stream that starts reading it only when the web request's body is read.
 *
 * Readable.toWeb() starts draining the node stream right away, even if nobody reads the web stream. The gateway
 * doesn't read the body of a hard navigation, which the app shell behind nodeNext() handles, so the app shell would
 * get an empty body.
 */
function lazyWebBody(nodeReq: http.IncomingMessage): ReadableStream<Uint8Array> {
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				reader ??= (stream.Readable.toWeb(nodeReq) as ReadableStream<Uint8Array>).getReader();
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
				} else {
					controller.enqueue(value);
				}
			},
			cancel(reason) {
				return reader ? reader.cancel(reason) : undefined;
			},
		},
		// don't pull before the body is read
		{ highWaterMark: 0 },
	);
}

function nodeRequestToWebRequest(nodeReq: http.IncomingMessage): Request {
	const headers = new Headers();

	for (const [key, value] of Object.entries(nodeReq.headers)) {
		if (Array.isArray(value)) {
			value.forEach((val) => headers.append(key, val));
		} else if (value) {
			headers.append(key, value);
		}
	}

	let body;
	if (nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD') {
		body = lazyWebBody(nodeReq);
	}

	const requestInit: RequestInitWithDuplex = {
		method: nodeReq.method,
		headers,
		body,
		duplex: body ? 'half' : undefined,
	};

	return new Request(nodeRequestToUrl(nodeReq), requestInit);
}

export function nodeRequestToUrl(nodeReq: http.IncomingMessage): URL {
	return new URL(`${isHttps(nodeReq) ? 'https' : 'http'}://${nodeReq.headers.host || 'localhost'}${nodeReq.url}`);
}

interface OriginResponse {
	head: Promise<ResponseInit>;
	body: ReadableStream<Uint8Array>;
}

/**
 * Intercepts the original node response object and splits it into two interfaces:
 * - originResponse (the readable interface): a promise that resolves to the response head and a readable stream of the origin response (response written by node's next() middleware)
 * - serverResponse (the writable interface): a new node-style response object that can be used to write into the underlying network socket
 *
 * This function is needed because node style middlewares share a single ServerResponse object and write to it directly, which makes it impossible to rewrite the response before sending it out to the client.
 *
 * Since the web-style middleware heavily utilizes the ability to rewrite responses, we need this function to intercept the node response and split it into the readable and writable interface.
 *
 * @param response
 * @param next
 * @param callNodeNextPromise
 * @returns
 */
function interceptNodeResponse(
	response: http.ServerResponse,
	next: () => void,
	callNodeNextPromise: Promise<void>,
): { originResponse: OriginResponse; serverResponse: http.ServerResponse } {
	let streamController: ReadableStreamDefaultController<any>;
	// whether the origin's write() returned false, so that it waits for a 'drain' event before it writes more
	let originNeedsDrain = false;
	// whether the body is still wanted: it isn't once the web middleware cancels it, or once it has ended or failed
	let originBodyOpen = true;
	const readableStream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				streamController = controller;
			},
			pull() {
				// The web middleware has read what was buffered, so the origin can write more.
				if (originNeedsDrain) {
					originNeedsDrain = false;
					originDrain.emit('drain');
				}
			},
			cancel() {
				// The web middleware no longer wants the body, typically because the client went away. The origin learns
				// about that from the 'close' event of its response. Whatever it still writes is dropped.
				originBodyOpen = false;
			},
		},
		// Buffer as much of the origin response as a node stream would, and then apply backpressure to the origin.
		new ByteLengthQueuingStrategy({ highWaterMark: stream.getDefaultHighWaterMark(false) }),
	);

	// patch response
	const orig = {
		flushHeaders: response.flushHeaders.bind(response),
		write: response.write.bind(response),
		writeHead: response.writeHead.bind(response),
		writeHeadUnbound: response.writeHead,
		end: response.end.bind(response),
		destroy: response.destroy.bind(response),
	};
	// The methods that add and remove event listeners, as they were when the request reached this middleware.
	const origListenerMethods = Object.fromEntries(LISTENER_METHODS.map((method) => [method, response[method]]));

	// The origin writes into the buffer above, not to the socket, so the 'drain' events it waits for are about that
	// buffer. They get an emitter of their own: on the response they would reach the writer of the outbound response
	// too, and wouldn't reach the origin at all behind compression middleware, which keeps the listeners of a response
	// to itself until the first write.
	const originDrain = new EventEmitter();
	for (const method of LISTENER_METHODS) {
		response[method] = function interceptingListenerMethod(this: http.ServerResponse, type: string | symbol) {
			const target = type === 'drain' ? originDrain : this;
			const fn = type === 'drain' ? originDrain[method] : origListenerMethods[method];
			(fn as Function).apply(target, arguments);
			return this;
		};
	}

	let originHead: ResponseInit;

	let originHeadResolve: (response: ResponseInit) => void;
	const originHeadPromise = new Promise<ResponseInit>((resolve) => {
		originHeadResolve = resolve;
	});

	/**
	 * Retrieves the origin response head and writes it to the web response.
	 *
	 * Params enable overriding the status code, status message, and headers.
	 */
	function retrieveAndSendOriginHead(
		statusCode?: number,
		statusMessage?: string,
		headers?: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[],
	) {
		if (originHead) {
			// the response head has already been flushed
			return;
		}

		originHead = {
			status: statusCode ?? response.statusCode,
			statusText: statusMessage ?? response.statusMessage,
			headers: { ...(response.getHeaders() as Record<string, string>), ...(headers as Record<string, string>) },
		};

		// Remove any already set headers, we'll write all headers when actually sending the response.
		// This allows the middleware to remove headers that were set by the node code.
		Object.keys(originHead.headers!).forEach((name) => {
			response.removeHeader(name);
		});

		originHeadResolve(originHead);
	}

	response.flushHeaders = function interceptingFlushHeaders() {
		retrieveAndSendOriginHead();
	} satisfies typeof http.ServerResponse.prototype.flushHeaders;

	response.writeHead = function interceptingWriteHead(statusCode: number): http.ServerResponse {
		const statusMessage: string = arguments[1] instanceof String ? (arguments[1] as string) : '';
		const headers: http.OutgoingHttpHeaders =
			arguments[1] instanceof Object ? (arguments[1] as http.OutgoingHttpHeaders) : arguments[2];

		retrieveAndSendOriginHead(statusCode, statusMessage, headers);

		return response;
	} satisfies typeof http.ServerResponse.prototype.writeHead;

	response.write = function interceptingWrite(chunk: any) {
		retrieveAndSendOriginHead();
		const encoding =
			chunk instanceof String
				? arguments[1] instanceof String
					? (arguments[1] as BufferEncoding)
					: 'utf8'
				: undefined;
		const callback = arguments[1] instanceof Function ? arguments[1] : arguments[2];

		if (!originBodyOpen) {
			if (callback) callback(null);
			return true;
		}

		const buffer = Buffer.from(chunk, encoding);
		streamController.enqueue(buffer);
		if (callback) callback(null);
		// like a node stream, accept the chunk either way, and ask the origin to wait for 'drain' once the buffer is full
		originNeedsDrain = (streamController.desiredSize ?? 0) <= 0;
		return !originNeedsDrain;
	} satisfies typeof http.ServerResponse.prototype.write;

	response.end = function interceptingEnd() {
		retrieveAndSendOriginHead();
		const chunk = arguments[0] instanceof Function ? null : arguments[0];
		const encoding =
			chunk instanceof String
				? arguments[1] instanceof String
					? (arguments[1] as BufferEncoding)
					: 'utf8'
				: undefined;
		const callback =
			arguments[0] instanceof Function ? arguments[0] : arguments[1] instanceof Function ? arguments[1] : arguments[2];

		if (originBodyOpen) {
			originBodyOpen = false;
			if (chunk) {
				const buffer = Buffer.from(chunk, encoding);
				streamController.enqueue(buffer);
			}
			streamController.close();
		}
		if (callback) callback(null);
		return response;
	} satisfies typeof http.ServerResponse.prototype.end;

	response.destroy = function interceptingDestroy(error?: Error) {
		if (originBodyOpen) {
			originBodyOpen = false;
			streamController.error(error ?? new Error('The origin response was destroyed before it ended.'));
		}
		return response;
	} satisfies typeof http.ServerResponse.prototype.destroy;

	// call the next node middleware when/if we receive a signal to do so
	callNodeNextPromise.then(() => {
		next();
	});

	// create a new ServerResponse object that has it's prototype set to the original response
	// this allows us to inherit everything from the original response while still restoring
	// the patched methods in a way that will keep the methods patched for anyone who doesn't
	// have a reference to this new response object.
	const restoredResponse = Object.create(response);

	restoredResponse.flushHeaders = orig.flushHeaders;
	restoredResponse.writeHead = orig.writeHead;
	restoredResponse.write = orig.write;
	restoredResponse.end = orig.end;
	restoredResponse.destroy = orig.destroy;
	// The listeners of the outbound response belong on the response itself. That also keeps them away from compression
	// middleware that follows the gateway, which patches on() to move the listeners of what it takes for the app's
	// response over to its own stream.
	for (const method of LISTENER_METHODS) restoredResponse[method] = origListenerMethods[method];

	return {
		originResponse: { head: originHeadPromise, body: readableStream },
		serverResponse: restoredResponse,
	};
}

/**
 * Converts an existing node response to a web response.
 *
 * @param nodeResponse the node response object that holds the socket to the original client
 * @param nodeNext node middleware next() function
 * @param callNodeNextPromise a promise that will resolve when/if the next middleware's nodeNext should be called
 * @returns an object with the originResponse promise and a function that can be used to send a response to the original client
 */
function nodeToWebResponse(
	nodeResponse: http.ServerResponse,
	nodeNext: () => void,
	callNodeNextPromise: Promise<void>,
): {
	originResponsePromise: Promise<Response>;
	sendResponse: (response: Response, clientAcceptEncoding?: string | null) => void;
} {
	const { originResponse, serverResponse: outboundServerResponse } = interceptNodeResponse(
		nodeResponse,
		nodeNext,
		callNodeNextPromise,
	);

	let originResponsePromise = originResponse.head.then((head) => {
		const originStatus = head.status;
		const body =
			(originStatus && originStatus < 200) || originStatus === 204 || originStatus === 205 || originStatus === 304
				? null
				: originResponse.body;

		return new Response(body, head);
	});

	/**
	 * @param response the response to send
	 * @param clientAcceptEncoding the client's Accept-Encoding (null if it sent none), to encode a response again that
	 *   was decoded for the gateway to rewrite. Left out, such a response is sent uncompressed.
	 */
	const sendResponse = (response: Response, clientAcceptEncoding?: string | null) => {
		// The client may have disconnected while the response was being prepared. There's nobody to send it to then, and
		// pipeline() throws for a destination that is already closed (Node.js 24+), so release the body instead.
		if (nodeResponse.destroyed || nodeResponse.closed) {
			response.body?.cancel().catch(() => {});
			return;
		}

		// The gateway decoded this response in order to rewrite it. Send it in the encoding it had, which is one the
		// client accepts, so that it doesn't reach the client bigger than it would without the gateway.
		const headers = new Headers(response.headers);
		const decodedEncoding = headers.get(DECODED_ENCODING_HEADER);
		headers.delete(DECODED_ENCODING_HEADER);
		const encoder =
			decodedEncoding && response.body && clientAcceptEncoding !== undefined
				? acceptsEncoding(clientAcceptEncoding, decodedEncoding) && createEncoder(decodedEncoding)
				: undefined;
		if (encoder) {
			headers.set('content-encoding', decodedEncoding!);
			headers.delete('content-length');
		}

		headers.forEach((value, name) => {
			nodeResponse.appendHeader(name, value);
		});
		outboundServerResponse.writeHead(response.status, response.statusText);

		if (response.body) {
			const body = stream.Readable.fromWeb(response.body as streamWeb.ReadableStream<any>);

			// pipeline() (unlike .pipe()) applies backpressure from the client to the body, and stops reading the body when
			// the client goes away.
			stream.pipeline(encoder ? [body, encoder, outboundServerResponse] : [body, outboundServerResponse], () => {});

			// When the body fails, abort the response, so that the client sees an aborted response instead of one that
			// never ends. pipeline() can't be relied on for this: an origin that sent its own response with pipeline()
			// and failed has had its response marked as destroyed by node, although we intercepted that destroy() call,
			// and pipeline() leaves a stream alone that is marked that way.
			body.once('error', (error) => {
				// a client that disconnects early is routine, anything else is worth knowing about
				if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
					console.error('WF Gateway: response body failed, aborted the response', error);
				}
				if (!nodeResponse.destroyed) outboundServerResponse.destroy(error);
			});
		} else {
			outboundServerResponse.end();
		}
	};

	return { originResponsePromise, sendResponse };
}

/**
 * Determines if a request is HTTPS.
 * @param {IncomingMessage | Request} req - The request object.
 * @returns {boolean} - Whether the request is HTTPS.
 * @see https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Forwarded-Proto
 */
export const isHttps = (req: http.IncomingMessage): boolean => {
	return req.headers['x-forwarded-proto'] === 'https' || (req.socket as any)?.encrypted === true;
};
