/**
 * The HTTP client behind a fragment's URL endpoint on Node.js.
 *
 * Node.js `fetch()` always decodes the response body and keeps the headers of the encoded payload, with no way to opt
 * out. The gateway passes most responses through, so it needs the origin's bytes with headers that match them.
 *
 * So this module goes one level deeper. `fetch()` comes from undici, which hands every request to a dispatcher, and only
 * decodes what the dispatcher returns. The gateway hands its requests to the same one: the global dispatcher, which apps
 * and platforms replace to add certificates, proxies, caches, mocks or internal hosts.
 *
 * UNDOCUMENTED: the Node.js docs don't say where it keeps the global dispatcher, see `UNDOCUMENTED_GLOBAL_DISPATCHER`.
 */

import stream from 'node:stream';
import type streamWeb from 'node:stream/web';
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
 * Node.js answers a client's `Expect: 100-continue` itself, so the origin isn't asked again. Like `fetch()`, this module
 * addresses the origin by its own name.
 */
const REQUEST_HEADERS_TO_DROP = [...HOP_BY_HOP_HEADERS, 'expect', 'host'];

/** What a Connection header may list, and a `Headers` object accepts. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~\w]+$/;

/** The reason phrases that a `Response` accepts. */
const REASON_PHRASE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * UNDOCUMENTED in Node.js: the name of the symbol on `globalThis` under which undici keeps its global dispatcher.
 *
 * `fetch()` in Node.js 22 and 24 (undici 6 and 7) uses this dispatcher. Node.js 26 (undici 8) has another one for itself,
 * and keeps this one in step with it, for code that uses the handlers of older versions like we do. undici sets it when it
 * loads, and the first `Request` loads it, so it always exists by the time the gateway sends a request.
 *
 * The documented way is `getGlobalDispatcher()` of the undici package, which would be a new dependency. Only the README of
 * undici 8 mentions the symbol: https://github.com/nodejs/undici#undicisetglobaldispatcherdispatcher
 *
 * If a version of Node.js drops it, `fetchUndecoded()` uses `fetch()`. Pages keep working, but assets leave the gateway
 * uncompressed. The tests fail on that version.
 */
const UNDOCUMENTED_GLOBAL_DISPATCHER = 'undici.globalDispatcher.1';

/** The part of undici's dispatcher API that this module relies on. https://undici.nodejs.org/api/Dispatcher */
interface Dispatcher {
	/** Sends a request, and reports its response by calling the methods of the handler. */
	dispatch(
		options: { origin: string; path: string; method: string; headers: Record<string, string>; body: unknown },
		handler: {
			/** The request is about to be sent. */
			onConnect(abort: (reason?: unknown) => void): void;
			/** The first bytes of the response arrived. */
			onResponseStarted(): void;
			/** `headers` is a flat list of names and values. Returns false to pause the response until `resume()`. */
			onHeaders(status: number, headers: RawHeaders, resume: () => void, statusText?: string): boolean;
			/** Returns false to pause the response. */
			onData(chunk: Uint8Array): boolean;
			onComplete(): void;
			onError(error: Error): void;
		},
	): boolean;
}

type RawHeaders = (string | Buffer | (string | Buffer)[])[];

/**
 * Sends a request and resolves with the origin's response as it is: the body isn't decoded, and the headers describe it.
 *
 * - It doesn't follow redirects.
 * - Cancelling the response body, or aborting the request's signal or the one in the options, aborts the request to the
 *   origin.
 * - The response body is read only as fast as it is consumed. A caller that doesn't need it has to cancel it, or it holds
 *   on to its connection.
 * - A GET or HEAD request is sent again once if its connection broke before the response started, because the origin can
 *   close an idle connection at the moment it is reused. undici doesn't always tell if the connection was a reused one.
 * - Rejects if the origin's response can't be a web `Response`, or if the body doesn't match its Content-Length.
 *
 * @returns the response, and if its body is encoded as its headers say. It always is, unless the global dispatcher is
 *   missing.
 */
export async function fetchUndecoded(
	request: Request,
	{ signal }: { signal?: AbortSignal } = {},
): Promise<{ response: Response; bodyState: BodyState }> {
	const headers: Record<string, string> = {};
	// Headers that the client's Connection header lists are kept: it could list the ones that the gateway added.
	request.headers.forEach((value, name) => {
		if (!REQUEST_HEADERS_TO_DROP.includes(name)) headers[name] = value;
	});
	// The origin finds the end of the request by this header. Without a body, it would take a part of the next request
	// on the same connection for it, which can be another client's.
	if (!request.body) delete headers['content-length'];

	const signals = signal ? [request.signal, signal] : [request.signal];
	const dispatcher = (globalThis as unknown as Record<symbol, Dispatcher | undefined>)[
		Symbol.for(UNDOCUMENTED_GLOBAL_DISPATCHER)
	];

	if (!dispatcher) {
		const { method, url, body } = request;
		const init = { method, headers, body, duplex: 'half', redirect: 'manual', signal: AbortSignal.any(signals) };
		const fetched = await fetch(url, init as RequestInit);
		const response = toResponse(fetched.status, fetched.statusText, new Headers(fetched.headers), fetched.body);
		return { response, bodyState: getFetchedBodyState(fetched) };
	}

	return { response: await dispatch(dispatcher, request, headers, signals), bodyState: 'encoded' };
}

/** If the origin reset the connection, or closed one that it had used before. */
function isConnectionLost(error: unknown): boolean {
	const { code, socket } = error as { code?: string; socket?: { bytesRead?: number } };
	// a connection that wasn't used before has received nothing
	if (code === 'UND_ERR_SOCKET') return Boolean(socket?.bytesRead);
	return code === 'ECONNRESET' || code === 'EPIPE';
}

/** Rejects only if no response arrived. Later errors are errors of the response's body. */
function dispatch(
	dispatcher: Dispatcher,
	request: Request,
	headers: Record<string, string>,
	signals: AbortSignal[],
	isRepeated = false,
): Promise<Response> {
	return new Promise((resolve, reject) => {
		const { origin, pathname, search } = new URL(request.url);
		const requestBody = request.body && stream.Readable.fromWeb(request.body as streamWeb.ReadableStream<Uint8Array>);
		// whoever reads it gets the error as well
		requestBody?.on('error', () => {});

		let responseStarted = false;
		let isComplete = false;
		let failure: { reason: unknown } | undefined;
		let abortDispatched: ((reason: unknown) => void) | undefined;
		let responseBody: ReadableStreamDefaultController<Uint8Array> | undefined;

		const settle = () => signals.forEach((signal) => signal.removeEventListener('abort', onClientAbort));
		const fail = (reason: unknown) => {
			if (failure) return;
			failure = { reason };
			settle();
			// the client still sends the rest of it, which somebody has to skip
			requestBody?.destroy();
			reject(reason);
			responseBody?.error(reason);
		};
		const abort = (reason: unknown) => {
			fail(reason);
			abortDispatched?.(reason);
		};
		const onClientAbort = (event: Event) => abort((event.target as AbortSignal).reason);

		signals.forEach((signal) => signal.addEventListener('abort', onClientAbort));
		const aborted = signals.find((signal) => signal.aborted);
		if (aborted) return abort(aborted.reason);

		dispatcher.dispatch(
			{ origin, path: pathname + search, method: request.method, headers, body: requestBody },
			{
				onConnect(abort) {
					abortDispatched = abort;
					// the client left while the request was waiting for a connection
					if (failure) abort(failure.reason);
				},
				onResponseStarted: () => void (responseStarted = true),
				onHeaders(status, rawHeaders, resume, statusText = '') {
					if (status < 200) return true;
					// some interceptors don't pass onResponseStarted() on
					responseStarted = true;
					const body = new ReadableStream<Uint8Array>({
						start: (controller) => void (responseBody = controller),
						pull: resume,
						cancel: abort,
					});
					try {
						resolve(toResponse(status, statusText, toHeaders(rawHeaders), request.method === 'HEAD' ? null : body));
					} catch (error) {
						abort(error);
						return true;
					}
					if (STATUSES_WITHOUT_BODY.includes(status)) {
						// A 304 can have the Content-Length of the full response. undici 6 waits for that body, and keeps the
						// connection until it times out. Any other response is complete by then.
						queueMicrotask(() => !isComplete && abort(new Error('The response has no body')));
					}
					return true;
				},
				onData(chunk) {
					// Right after resume(), undici reports a chunk without data. Pausing for it would never let the next one in.
					if (failure || !chunk.length) return true;
					responseBody!.enqueue(chunk);
					return responseBody!.desiredSize! > 0;
				},
				onComplete() {
					isComplete = true;
					settle();
					if (!failure) responseBody!.close();
				},
				onError(error) {
					const canRepeat = !request.body && ['GET', 'HEAD'].includes(request.method) && !isRepeated;
					if (failure || responseStarted || !canRepeat || !isConnectionLost(error)) return fail(error);
					settle();
					resolve(dispatch(dispatcher, request, headers, signals, true));
				},
			},
		);
	});
}

const STATUSES_WITHOUT_BODY = [204, 205, 304];

function toHeaders(rawHeaders: RawHeaders): Headers {
	const headers = new Headers();
	for (let i = 0; i < rawHeaders.length; i += 2) {
		// the interceptors of undici 7 put the values of a repeated header into an array
		for (const value of [rawHeaders[i + 1]].flat()) {
			headers.append(rawHeaders[i].toString('latin1' as never), value.toString('latin1' as never));
		}
	}
	return headers;
}

/** Throws if the origin's response can't be a web `Response`, for example because of its status. */
function toResponse(status: number, statusText: string, headers: Headers, body: ReadableStream | null): Response {
	const listed = (headers.get('connection') ?? '').split(',').map((name) => name.trim());
	[...HOP_BY_HOP_HEADERS, ...listed].filter((name) => HEADER_NAME.test(name)).forEach((name) => headers.delete(name));

	return new Response(STATUSES_WITHOUT_BODY.includes(status) ? null : body, {
		status,
		statusText: REASON_PHRASE.test(statusText) ? statusText : '',
		headers,
	});
}
