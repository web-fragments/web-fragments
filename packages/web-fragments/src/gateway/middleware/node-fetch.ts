/**
 * The HTTP client behind a fragment's URL endpoint on Node.js: `fetch()`, without its decoding.
 *
 * Node.js `fetch()` always decodes the response body and keeps the headers of the encoded payload, with no way to opt
 * out. The gateway passes most responses through, so it needs the origin's bytes with headers that match them.
 *
 * `fetch()` comes from undici, which hands every request to a dispatcher. Requests of the gateway go to the same one as
 * all others: the global dispatcher, which apps and platforms replace to add certificates, proxies, caches, mocks or
 * internal hosts. In between, this module hides the Content-Encoding of the response from `fetch()`, which then has
 * nothing to decode, and the statuses that `fetch()` handles itself.
 *
 * UNDOCUMENTED: this module depends on one thing that the Node.js docs don't describe, where Node.js keeps the global
 * dispatcher. Only `getGlobalDispatchers()` uses it, see there.
 */

import { getFetchedBodyState, type BodyState } from './node-encoding';

/**
 * Headers that describe one connection, not the message. They aren't forwarded in either direction.
 * https://www.rfc-editor.org/rfc/rfc9110#name-connection
 */
const HOP_BY_HOP_HEADERS = [
	'connection',
	'http2-settings',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'proxy-connection',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
];

/**
 * Node.js answers a client's `Expect: 100-continue` itself, so the origin isn't asked again. Like any client, `fetch()`
 * addresses the origin by its own name.
 */
const REQUEST_HEADERS_TO_DROP = [...HOP_BY_HOP_HEADERS, 'expect', 'host'];

/**
 * The values of the headers that `fetch()` adds to a request by itself. It overrides Sec-Fetch-Mode, and adds only those
 * that are missing of the others. The Accept-Encoding depends on the version of undici and on the protocol.
 */
const HEADERS_ADDED_BY_FETCH: Record<string, string[] | undefined> = {
	accept: ['*/*'],
	'accept-encoding': ['gzip, deflate', 'br, gzip, deflate', 'br, gzip, deflate, zstd', 'identity'],
	'accept-language': ['*'],
	'cache-control': ['no-cache'],
	pragma: ['no-cache'],
	'sec-fetch-mode': ['cors'],
	'user-agent': ['node', 'undici'],
};

/**
 * Response headers that carry what `fetch()` must not see past it. They are a part of the response, so that they are
 * still there if the app replaced `fetch()` with a function that caches or shares responses. Nobody else sees them.
 */
const ORIGIN_CONTENT_ENCODING = 'web-fragments-content-encoding';
const ORIGIN_STATUS = 'web-fragments-status';

/** `fetch()` answers 407 with an error, and sends the request again after a 421. */
const STATUSES_HANDLED_BY_FETCH = [407, 421];

/** With `redirect: 'error'`, `fetch()` rejects if the response has one of these. */
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

/**
 * Before undici 8 (Node.js 26), `fetch()` copies the request in case it has to send it again, and so keeps a whole upload
 * in memory. Only a request that can't ask for credentials, and that fails on a redirect, isn't copied.
 */
const fetchCopiesUploads = Number(process.versions.undici?.split('.')[0]) < 8;

/** What a Connection header may list, and a `Headers` object accepts. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~\w]+$/;

/** The reason phrases that a `Response` accepts. */
const REASON_PHRASE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * Keeps a response of `fetch()` as long as its body. undici cancels the body of a response that was garbage collected,
 * also if the stream has moved on to another `Response` that nobody reads yet.
 */
const responseOfBody = new WeakMap<ReadableStream, Response>();

/**
 * Sends a request and resolves with the origin's response as it is: the body isn't decoded, and the headers describe it.
 *
 * - It doesn't follow redirects.
 * - The origin gets the headers of the request, and none that `fetch()` adds by itself. If the app replaced `fetch()`
 *   with a function that changes headers, those changes apply.
 * - Cancelling the response body, or aborting the request's signal or the one in the options, aborts the request to the
 *   origin.
 * - A caller that doesn't need the response body has to cancel it, or it holds on to its connection.
 * - A GET or HEAD request is sent again once if its connection broke before the response started, because the origin can
 *   close an idle connection at the moment it is reused. undici doesn't always tell if the connection was a reused one.
 * - Rejects if the origin's response can't be a web `Response`, or if the body doesn't match its Content-Length.
 *
 * @returns the response, and if its body is encoded as its headers say. It always is, unless something bypassed this
 *   module, such as a mock of `fetch()`.
 */
export async function fetchUndecoded(
	request: Request,
	{ signal }: { signal?: AbortSignal } = {},
): Promise<{ response: Response; bodyState: BodyState }> {
	const exchange = new Exchange(request, signal);
	try {
		return toResponse(await exchange.send(), exchange);
	} catch (error) {
		// the response may have arrived, but not be one that a `Response` can hold
		const clientLeft = exchange.signal.aborted;
		exchange.abort(error);

		const canRepeat = !request.body && ['GET', 'HEAD'].includes(request.method);
		if (clientLeft || !canRepeat || exchange.responseStarted || !isConnectionLost(error)) throw error;
	}

	const repeated = new Exchange(request, signal);
	return toResponse(await repeated.send(), repeated);
}

/** If the origin reset the connection, or closed one that it had used before. */
function isConnectionLost(error: unknown): boolean {
	const { cause } = error as { cause?: { code?: string; socket?: { bytesRead?: number } } };
	if (cause?.code === 'UND_ERR_SOCKET') {
		// a connection that wasn't used before has received nothing
		return Boolean(cause.socket?.bytesRead);
	}
	return cause?.code === 'ECONNRESET' || cause?.code === 'EPIPE';
}

/** The parts of undici's dispatcher API that this module relies on. https://undici.nodejs.org/api/Dispatcher */
interface Dispatcher {
	/** Sends a request, and reports its response by calling the methods of the handler. */
	dispatch(options: { headers?: unknown }, handler: ResponseHandler): boolean;
	isMockActive?: boolean;
}

/**
 * The callbacks that `fetch()` passes to a dispatcher with each request, to receive the response. undici 8 renamed them,
 * so there are two versions, and a dispatcher only calls the ones that it knows.
 */
type ResponseHandler = ResponseHandlerV1 | ResponseHandlerV2;

/** What `fetch()` passes in Node.js 22 and 24 (undici 6 and 7). */
interface ResponseHandlerV1 {
	onConnect?(abort: (reason: unknown) => void): void;
	onHeaders(status: number, headers: RawHeaders, resume: () => void, statusText: string): boolean;
	onComplete?(trailers: RawHeaders): void;
	onError?(error: Error): void;
}

/** What `fetch()` passes in Node.js 26 (undici 8). */
interface ResponseHandlerV2 {
	onRequestStart?(controller: { abort(reason: unknown): void }): void;
	onResponseStart(controller: object, status: number, headers: Record<string, unknown>, statusText: string): void;
	onResponseEnd?(controller: object, trailers: Record<string, unknown>): void;
	onResponseError?(controller: object, error: Error): void;
}

/**
 * UNDOCUMENTED in Node.js: the names of the symbols on `globalThis` under which the undici inside Node.js
 * keeps its global dispatcher.
 *
 * - `.1`: what `fetch()` uses in Node.js 22 and 24 (undici 6 and 7).
 * - `.2`: what `fetch()` uses in Node.js 26 (undici 8), which also keeps a wrapper for the handlers of older versions
 *   under `.1`. undici 7.27 and newer 7.x versions set it too, but don't use it.
 *
 * undici sets them when it loads, and the first `Request` loads it. So they always exist by the time the gateway sends one.
 *
 * The documented way is `getGlobalDispatcher()` of the undici package, which would be a new dependency. It reads the same
 * symbols. Only the README of undici 8 mentions them: https://github.com/nodejs/undici#undicisetglobaldispatcherdispatcher
 *
 * If a version of Node.js moves the dispatcher, `getGlobalDispatchers()` finds none, and `send()` calls `fetch()`
 * without our dispatcher. Responses then arrive decoded and say so (see `BodyState`), so pages keep working, but leave
 * the gateway uncompressed unless it compresses them. The tests fail on that version.
 */
const UNDOCUMENTED_GLOBAL_DISPATCHER_V1 = 'undici.globalDispatcher.1';
const UNDOCUMENTED_GLOBAL_DISPATCHER_V2 = 'undici.globalDispatcher.2';

/**
 * The dispatchers that `fetch()` uses by default. `v1` calls the methods of a `ResponseHandlerV1`, `v2` those of a
 * `ResponseHandlerV2`. Which of them exist depends on the version of Node.js, see above.
 */
function getGlobalDispatchers(): { v1?: Dispatcher; v2?: Dispatcher } {
	const globals = globalThis as unknown as Record<symbol, Dispatcher | undefined>;
	return {
		v1: globals[Symbol.for(UNDOCUMENTED_GLOBAL_DISPATCHER_V1)],
		v2: globals[Symbol.for(UNDOCUMENTED_GLOBAL_DISPATCHER_V2)],
	};
}

/** One request to the origin and its response. */
class Exchange {
	/** If a part of the response arrived. The origin handled the request then. */
	responseStarted = false;

	#request: Request;
	#headers: Record<string, string> = {};
	#abortController = new AbortController();
	#clientSignals: AbortSignal[] = [];
	/**
	 * Aborts the request that undici sent. `fetch()` does so too when its signal is aborted, but only until the `Request`
	 * that it made internally is garbage collected. This isn't a listener of that signal: undici 6 and 7 hold on to the
	 * signal until then, so a listener that leads back to the request would keep both forever.
	 */
	#abortDispatched?: (reason: unknown) => void;
	#bodyReader?: ReadableStreamDefaultReader<Uint8Array>;
	#statusesToHide = STATUSES_HANDLED_BY_FETCH;

	constructor(request: Request, signal?: AbortSignal) {
		this.#request = request;
		// Headers that the client's Connection header lists are kept: it could list the ones that the gateway added.
		request.headers.forEach((value, name) => {
			if (!REQUEST_HEADERS_TO_DROP.includes(name)) this.#headers[name] = value;
		});
		// The origin finds the end of the request by this header. Without a body, it would take a part of the next request
		// on the same connection for it, which can be another client's.
		if (!request.body) delete this.#headers['content-length'];

		this.#clientSignals = signal ? [request.signal, signal] : [request.signal];
		for (const clientSignal of this.#clientSignals) {
			clientSignal.addEventListener('abort', this.#onClientAbort);
		}
		const aborted = this.#clientSignals.find((clientSignal) => clientSignal.aborted);
		if (aborted) this.abort(aborted.reason);
	}

	get signal() {
		return this.#abortController.signal;
	}

	/** Aborts `fetch()` and the request to the origin, and lets go of the client's signals. */
	abort(reason: unknown) {
		this.#settle();
		this.#abortController.abort(reason);
		this.#abortDispatched?.(reason);
		// fetch() doesn't do this if it failed before it read the body, for example without a connection
		this.#bodyReader?.cancel(reason).catch(() => {});
	}

	async send(): Promise<Response> {
		const { method, url, body } = this.#request;
		// none if Node.js moved them, see UNDOCUMENTED_GLOBAL_DISPATCHER_V1. Then fetch() still works, but decodes.
		const { v1, v2 } = getGlobalDispatchers();
		const dispatcher = (v1 || v2) && this.#createDispatcher();
		const avoidCopy = Boolean(body && dispatcher && fetchCopiesUploads);
		if (avoidCopy) this.#statusesToHide = [...STATUSES_HANDLED_BY_FETCH, ...REDIRECT_STATUSES];
		try {
			return await globalThis.fetch(url, {
				method,
				headers: this.#headers,
				body: body && this.#readBody(body),
				...(body && { duplex: 'half' }),
				redirect: avoidCopy ? 'error' : 'manual',
				...(avoidCopy && { window: null }),
				signal: this.signal,
				...(dispatcher && { dispatcher }),
			} as RequestInit);
		} catch (error) {
			this.#settle();
			throw error;
		}
	}

	#onClientAbort = (event: Event) => this.abort((event.target as AbortSignal).reason);

	/** Lets go of the client's signals. */
	#settle = () => {
		for (const signal of this.#clientSignals) signal.removeEventListener('abort', this.#onClientAbort);
	};

	/**
	 * Passes a body on, and aborts the request if it doesn't have the length that its Content-Length header says. undici
	 * checks it too, but some versions then never settle the request.
	 *
	 * This isn't a `TransformStream`, because `abort()` has to cancel the body at once, also while a chunk waits in there.
	 */
	#readBody(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
		const contentLength = this.#headers['content-length'];
		const reader = (this.#bodyReader = body.getReader());
		let length = 0;
		const fail = () => {
			const error = new Error(`The request body doesn't match its Content-Length of ${contentLength}`);
			this.abort(error);
			throw error;
		};
		return new ReadableStream<Uint8Array>(
			{
				pull: async (controller) => {
					const { done, value } = await reader.read();
					length += value?.byteLength ?? 0;
					// not "length > ...", so that it also fails if the header isn't a number
					if (contentLength !== undefined && !(length <= Number(contentLength))) fail();
					if (!done) return controller.enqueue(value);
					// a body that was cancelled ends as well, but it isn't complete
					this.signal.throwIfAborted();
					if (contentLength !== undefined && length !== Number(contentLength)) fail();
					controller.close();
				},
				cancel: (reason) => reader.cancel(reason),
			},
			{ highWaterMark: 0 },
		);
	}

	#createDispatcher(): Dispatcher {
		return {
			dispatch: (options, handler) => {
				const { v1, v2 } = getGlobalDispatchers();
				// onHeaders() only exists in the handlers of undici 6 and 7
				const globalDispatcher = 'onHeaders' in handler ? v1 : (v2 ?? v1);
				return globalDispatcher!.dispatch(
					{ ...options, headers: this.#withoutAddedHeaders(options.headers as Record<string, string>) },
					this.#wrapHandler(handler),
				);
			},
			// fetch() passes the request body to undici's MockAgent in another form
			get isMockActive() {
				const { v1, v2 } = getGlobalDispatchers();
				return v1?.isMockActive || v2?.isMockActive;
			},
		};
	}

	/** Takes the headers that `fetch()` added by itself out again. */
	#withoutAddedHeaders(headers: Record<string, string>): Record<string, string> {
		const result: Record<string, string> = {};
		for (const [name, value] of Object.entries(headers)) {
			const key = name.toLowerCase();
			const own = this.#headers[key];
			const isAdded =
				HEADERS_ADDED_BY_FETCH[key]?.includes(value) ||
				// for a request with a Range header, it appends to the header
				(key === 'accept-encoding' && value === `${own}, identity`);
			if (!isAdded) result[name] = value;
			else if (own === undefined) continue;
			// Otherwise fetch() had a header to send, so a replaced fetch() has set this value, or removed the client's.
			else result[name] = key === 'sec-fetch-mode' || value === `${own}, identity` ? own : value;
		}
		return result;
	}

	/** Wraps the handler that `fetch()` receives the response with. */
	#wrapHandler(handler: ResponseHandler): ResponseHandler {
		const wrap = (name: string, before: (args: any[]) => void) => {
			const listener = (handler as unknown as Record<string, unknown>)[name];
			if (typeof listener !== 'function') return;
			wrappers[name] = (...args: unknown[]) => {
				before(args);
				return listener.apply(handler, args);
			};
		};
		const wrappers: Record<string, unknown> = {};

		wrap('onResponseStarted', () => (this.responseStarted = true));
		// ResponseHandlerV1
		wrap('onConnect', ([abort]) => this.#onDispatched(abort));
		wrap('onHeaders', (args) => {
			args[1] = this.#hideFromFetch(args[0], args[1]);
			args[0] = this.#visibleStatus(args[0]);
		});
		wrap('onComplete', this.#settle);
		wrap('onError', this.#settle);
		// ResponseHandlerV2
		wrap('onRequestStart', ([controller]) => this.#onDispatched((reason) => controller.abort(reason)));
		wrap('onResponseStart', (args) => {
			const [controller, status, headers] = args;
			const rawHeaders = controller?.rawHeaders;
			if (rawHeaders) args[0] = withRawHeaders(controller, this.#hideFromFetch(status, rawHeaders));
			args[1] = this.#visibleStatus(status);
			args[2] = this.#hideFromFetch(status, headers);
		});
		wrap('onResponseEnd', this.#settle);
		wrap('onResponseError', this.#settle);

		return new Proxy(handler, {
			get(target, name) {
				if (typeof name === 'string' && name in wrappers) return wrappers[name];
				const value = Reflect.get(target, name, target) as unknown;
				return typeof value === 'function' ? value.bind(target) : value;
			},
			// undici's ProxyAgent replaces methods of the handler, for example
			set(_target, name, value) {
				wrappers[name as string] = value;
				return true;
			},
		});
	}

	#visibleStatus = (status: number) => (this.#statusesToHide.includes(status) ? 400 : status);

	#hideFromFetch = (status: number, headers: RawHeaders | Record<string, unknown>) =>
		hideFromFetch(headers, { status, isStatusHidden: this.#visibleStatus(status) !== status });

	#onDispatched(abort: (reason: unknown) => void) {
		this.#abortDispatched = abort;
		// the client left while the request was waiting for a connection
		if (this.signal.aborted) queueMicrotask(() => abort(this.signal.reason));
	}
}

/** Moves what `fetch()` must not see to other headers, where `toResponse()` finds it. */
function hideFromFetch(
	headers: RawHeaders | Record<string, unknown>,
	{ status, isStatusHidden }: { status: number; isStatusHidden: boolean },
): object {
	if (status < 200) return headers;

	const encodings: unknown[] = [];
	const rest: [name: unknown, value: unknown][] = [];
	for (const [name, value] of toHeaderPairs(headers)) {
		const key = String(name).toLowerCase();
		if (key === 'content-encoding') encodings.push(value);
		// not from an origin
		else if (key !== ORIGIN_CONTENT_ENCODING && key !== ORIGIN_STATUS) rest.push([name, value]);
	}

	const add = (name: string, value: string) =>
		rest.push(Array.isArray(headers) ? [Buffer.from(name), Buffer.from(value)] : [name, value]);
	// also if it's empty, which tells a response without an encoding from one that didn't come through here
	add(ORIGIN_CONTENT_ENCODING, encodings.flat().map(String).join(', '));
	if (isStatusHidden) add(ORIGIN_STATUS, String(status));

	return Array.isArray(headers) ? rest.flat() : Object.fromEntries(rest);
}

function toHeaderPairs(headers: RawHeaders | Record<string, unknown>): [name: unknown, value: unknown][] {
	if (!Array.isArray(headers)) return Object.entries(headers ?? {});

	// A flat list of names and values. The interceptors of undici 7 put the values of a repeated header into an array,
	// which fetch() in Node.js 22 would take for one value: two cookies would become one.
	const pairs: [unknown, unknown][] = [];
	for (let i = 0; i < headers.length; i += 2) {
		const value = headers[i + 1];
		for (const item of Array.isArray(value) ? value : [value]) pairs.push([headers[i], item]);
	}
	return pairs;
}

type RawHeaders = (string | Buffer | (string | Buffer)[])[];

/** The controller with other raw headers. It belongs to other handlers as well, such as a cache, so it isn't changed. */
function withRawHeaders(controller: object, rawHeaders: unknown): object {
	return new Proxy(controller, {
		get(target, name) {
			if (name === 'rawHeaders') return rawHeaders;
			const value = Reflect.get(target, name, target) as unknown;
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}

/** Throws if the origin's response can't be a web `Response`, for example because of its status. */
function toResponse(fetched: Response, exchange: Exchange): { response: Response; bodyState: BodyState } {
	const headers = new Headers(fetched.headers);
	const contentEncoding = headers.get(ORIGIN_CONTENT_ENCODING);
	const status = Number(headers.get(ORIGIN_STATUS) ?? fetched.status);
	headers.delete(ORIGIN_CONTENT_ENCODING);
	headers.delete(ORIGIN_STATUS);
	if (contentEncoding) headers.set('content-encoding', contentEncoding);

	const listed = (headers.get('connection') ?? '').split(',').map((name) => name.trim());
	[...HOP_BY_HOP_HEADERS, ...listed].filter((name) => HEADER_NAME.test(name)).forEach((name) => headers.delete(name));

	if (fetched.body) {
		responseOfBody.set(fetched.body, fetched);
	} else {
		// A 304 can have the Content-Length of the full response. undici 6 waits for that body, and keeps the connection
		// until it times out. This does nothing if the response is complete.
		exchange.abort(new Error('The response has no body'));
	}

	const response = new Response(fetched.body, {
		status,
		statusText: REASON_PHRASE.test(fetched.statusText) ? fetched.statusText : '',
		headers,
	});
	return { response, bodyState: contentEncoding === null ? getFetchedBodyState(fetched) : 'encoded' };
}
