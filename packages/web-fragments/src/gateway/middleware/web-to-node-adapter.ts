import { EventEmitter } from 'node:events';
import stream from 'node:stream';
import streamWeb from 'node:stream/web';
import http from 'node:http';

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

/** Set by the web middleware on an error that it has logged, see web.ts. */
const LOGGED = Symbol.for('web-fragments:logged-error');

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
 * @param webMiddleware The middleware to adapt.
 * @returns The resulting node-style middleware.
 */
export function webToNodeMiddleware(
	webMiddleware: (req: Request, next: (request?: Request) => Promise<Response>) => Promise<Response>,
) {
	return async function nodeMiddleware(
		nodeRequest: http.IncomingMessage,
		nodeResponse: http.ServerResponse,
		nodeNext: (error?: unknown) => void,
	) {
		let webRequest: Request;
		try {
			webRequest = nodeRequestToWebRequest(nodeRequest);
		} catch (error) {
			// Not every HTTP request can be a web Request: a TRACE request can't, for example. Express 4 and connect don't
			// handle rejected promises, so a rejection would terminate the process instead of failing the request.
			return nodeNext(error);
		}

		let callNodeNextResolve: () => void;
		const callNodeNextPromise = new Promise<void>((res) => {
			callNodeNextResolve = res;
		});

		const { originResponsePromise, sendResponse } = nodeToWebResponse(nodeResponse, nodeNext, callNodeNextPromise);
		const webNext = function webNodeCompatNext(request?: Request): Promise<Response> {
			// the node middlewares that follow read the node request, so give it the headers of the request we were passed
			if (request) applyRequestHeaderChanges(nodeRequest, webRequest.headers, request.headers);
			// send a signal that we want the nodeNext fn to be called
			callNodeNextResolve();
			return originResponsePromise;
		};

		const processedWebResponse = await webMiddleware(webRequest, webNext);
		sendResponse(processedWebResponse);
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

	// Two writers share this event emitter: the origin, and the outbound response created below. Each pipeline() adds
	// several listeners, so together they exceed node's default limit and trigger a false MaxListenersExceededWarning.
	// Make room for the second writer. A limit of 0 means unlimited, leave that alone.
	const maxListeners = response.getMaxListeners();
	if (maxListeners > 0) response.setMaxListeners(maxListeners + EventEmitter.defaultMaxListeners);

	// patch response
	const orig = {
		flushHeaders: response.flushHeaders.bind(response),
		write: response.write.bind(response),
		writeHead: response.writeHead.bind(response),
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
	void callNodeNextPromise.then(() => {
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
	sendResponse: (response: Response) => void;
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

	const sendResponse = (response: Response) => {
		// The client may have disconnected while the response was being prepared. There's nobody to send it to then, and
		// pipeline() throws for a destination that is already closed (Node.js 24+), so release the body instead.
		if (nodeResponse.destroyed || nodeResponse.closed) {
			response.body?.cancel().catch(() => {});
			return;
		}

		response.headers.forEach((value, name) => {
			nodeResponse.appendHeader(name, value);
		});
		outboundServerResponse.writeHead(response.status, response.statusText);

		if (response.body) {
			const body = stream.Readable.fromWeb(response.body as streamWeb.ReadableStream<any>);

			// pipeline() (unlike .pipe()) applies backpressure from the client to the body, and stops reading the body when
			// the client goes away.
			stream.pipeline(body, outboundServerResponse, () => {});

			// When the body fails, abort the response, so that the client sees an aborted response instead of one that
			// never ends. pipeline() can't be relied on for this: an origin that sent its own response with pipeline()
			// and failed has had its response marked as destroyed by node, although we intercepted that destroy() call,
			// and pipeline() leaves a stream alone that is marked that way.
			body.once('error', (error) => {
				// a client that disconnects early is routine, anything else is worth knowing about, unless the web
				// middleware has logged it already (it marks the errors of pierced fragments, which it logs by name)
				const alreadyLogged = (error as { [LOGGED]?: boolean } | null)?.[LOGGED] === true;
				if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE' && !alreadyLogged) {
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
