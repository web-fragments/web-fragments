import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';

import {
	redactCredentials,
	type FragmentConfig,
	type FragmentGateway,
	type FragmentMiddlewareOptions,
} from '../fragment-gateway';
import { routeHandshake, tagRedirect, withPathAndSearch } from '../tagged-requests';
import { resolveEndpointResult } from './web';
import { nodeRequestToUrl } from './web-to-node-adapter';

/** How long a fragment can take to answer a handshake: as long as fetch() in Node.js waits for response headers. */
const ANSWER_TIMEOUT_MS = 300_000;

/** Headers about the connection between the fragment and the gateway, not the one between the gateway and the browser. */
const REFUSAL_CONNECTION_HEADERS = ['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'upgrade'];

/**
 * Headers about the connection between the browser and the gateway, or about a body, which a handshake doesn't have. Node.js
 * throws when it's asked to send some of them.
 */
const HANDSHAKE_CONNECTION_HEADERS = [
	'keep-alive',
	'proxy-connection',
	'proxy-authorization',
	'te',
	'trailer',
	'transfer-encoding',
	'content-length',
	'expect',
];

/** Endpoint functions for which it was reported that they can't answer a handshake themselves. */
const reportedEndpoints = new WeakSet<Function>();

/**
 * Sends a fragment's WebSocket handshake to the fragment's endpoint, and connects the two sockets if the fragment
 * accepts it. The gateway doesn't read the messages.
 *
 * @returns false if the handshake isn't for the gateway, which then doesn't touch the socket
 */
export function tunnelHandshake(
	gateway: FragmentGateway,
	options: FragmentMiddlewareOptions,
	request: http.IncomingMessage,
	socket: Duplex,
	head: Buffer,
): boolean {
	if (request.headers.upgrade?.toLowerCase() !== 'websocket') return false;

	let requestUrl: URL;
	try {
		requestUrl = nodeRequestToUrl(request);
	} catch {
		return false;
	}
	const route = routeHandshake(gateway, requestUrl);
	if (!route) return false;

	// without a listener, a browser that disconnects at the wrong time would crash the process
	socket.on('error', () => socket.destroy());

	if (route.type === 'unknown') {
		refuse(socket, 404, '<none>');
		return true;
	}

	const { tag, url } = route;
	const { fragmentId } = route.fragment;

	const failToConnect = (error: unknown, target?: string) => {
		const reason = target
			? ` to ${target}`
			: '. Its endpoint function has to return the origin of its server, or a Request, because fetch() in Node.js' +
				" doesn't support WebSockets";
		console.error(`Web Fragments: failed to connect a WebSocket of fragment "${fragmentId}"${reason}`, error);
		refuse(socket, 502, fragmentId);
	};

	// The browser gave up before the fragment answered. The server's sockets stay half-open when the other side closes the
	// connection, so that emits only 'end'.
	const giveUp = () => socket.destroy();
	socket.once('end', giveUp);

	// This runs in an event listener, so an uncaught error would end the process: the endpoint isn't a URL or is a getter
	// that throws, or Node.js can't send one of the headers.
	let endpoint: FragmentConfig['endpoint'] | undefined;
	try {
		endpoint = route.fragment.endpoint;
		const headers = handshakeHeaders(request, requestUrl, options);
		if (typeof endpoint !== 'function') {
			openTunnel(withPathAndSearch(endpoint, url.pathname + url.search), headers);
			return true;
		}
		resolveHandshake(route.fragment, endpoint, new Request(url, { headers: toHeaders(headers) }), options)
			.then((target) => {
				// the browser gave up in the meantime
				if (!socket.writable) return;
				if (target) openTunnel(target.url, target.headers);
				else refuse(socket, 501, fragmentId);
			})
			.catch((error) => failToConnect(error));
	} catch (error) {
		if (typeof endpoint === 'function') {
			failToConnect(error);
		} else {
			// only the message, because the error for an invalid url also has the url, with any credentials
			failToConnect(error instanceof Error ? error.message : error, redactCredentials(String(endpoint)));
		}
	}
	return true;

	function openTunnel(target: URL, headers: http.OutgoingHttpHeaders) {
		const upstream = (target.protocol === 'https:' ? https : http).request(target, {
			headers: { ...headers, host: target.host },
			// the connection is used for the socket's whole life, so it can't come from or go back to a pool
			agent: false,
			timeout: ANSWER_TIMEOUT_MS,
		});

		const abort = () => upstream.destroy();
		socket.once('close', abort);

		let answered = false;
		const forwardedHost = request.headers['x-forwarded-host']?.toString();

		/** Writes the fragment's status line and headers to the browser. */
		const writeHead = (response: http.IncomingMessage, headersToDrop: string[] = []) => {
			answered = true;
			const lines = [`HTTP/1.1 ${response.statusCode} ${response.statusMessage}`];
			for (let i = 0; i < response.rawHeaders.length; i += 2) {
				const name = response.rawHeaders[i].toLowerCase();
				if (name === 'x-web-fragment-id' || headersToDrop.includes(name)) continue;
				let value = response.rawHeaders[i + 1];
				if (name === 'location' && tag) value = tagRedirect(value, tag, requestUrl, forwardedHost);
				lines.push(`${response.rawHeaders[i]}: ${value}`);
			}
			if (headersToDrop.length) lines.push('Connection: close');
			lines.push(`X-Web-Fragment-Id: ${fragmentId}`, '', '');
			// header values are bytes, which Node.js represents as latin1
			socket.write(lines.join('\r\n'), 'latin1');
		};

		upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
			socket.off('end', giveUp);
			socket.off('close', abort);
			writeHead(response);
			connect(socket, head, upstreamSocket, upstreamHead);
		});

		// The fragment refused the handshake, for example with a 403. Node.js has decoded a chunked body, so end the body by
		// closing the connection instead of with the fragment's headers.
		upstream.on('response', (response) => {
			writeHead(response, REFUSAL_CONNECTION_HEADERS);
			response.on('error', () => socket.destroy());
			destroyOnceSent(socket);
			response.pipe(socket);
		});

		upstream.on('timeout', () => {
			if (answered) socket.destroy();
			else refuse(socket, 504, fragmentId);
			upstream.destroy();
		});

		upstream.on('error', (error) => {
			if (answered) {
				// the body of a refusal broke off
				socket.destroy();
				return;
			}
			// the browser gave up, or the fragment took too long
			if (!socket.writable) return;
			failToConnect(error, target.origin);
		});

		upstream.end();
	}
}

/**
 * Asks an endpoint function which server a handshake goes to. Returns null if the function answered the handshake itself,
 * which can't connect a WebSocket on Node.js.
 */
async function resolveHandshake(
	{ fragmentId }: FragmentConfig,
	endpoint: Extract<FragmentConfig['endpoint'], Function>,
	handshake: Request,
	{ additionalHeaders }: FragmentMiddlewareOptions,
): Promise<{ url: URL; headers: http.OutgoingHttpHeaders } | null> {
	const result = await resolveEndpointResult(
		await endpoint(handshake, { redirect: 'manual' }),
		handshake,
		fragmentId,
		additionalHeaders,
	);
	if (result instanceof Request) {
		const url = new URL(result.url);
		if (!/^https?:$/.test(url.protocol)) throw new Error(`Can't connect to a ${url.protocol} url`);
		return { url, headers: Object.fromEntries(result.headers) };
	}
	result.body?.cancel().catch(() => {});
	if (!reportedEndpoints.has(endpoint)) {
		reportedEndpoints.add(endpoint);
		console.error(
			`Web Fragments: can't connect a WebSocket of fragment "${fragmentId}", because its endpoint function returned a` +
				` Response, and fetch() in Node.js doesn't support WebSockets. Return the origin of the fragment's server, or a` +
				` Request, at least if the request has an \`Upgrade: websocket\` header.`,
		);
	}
	return null;
}

function toHeaders(nodeHeaders: http.OutgoingHttpHeaders): Headers {
	const headers = new Headers();
	for (const [name, value] of Object.entries(nodeHeaders)) {
		for (const item of [value].flat()) if (item !== undefined) headers.append(name, String(item));
	}
	return headers;
}

/** The headers of any request that the gateway sends to a fragment, see fetchFragment() in web.ts. */
function handshakeHeaders(
	request: http.IncomingMessage,
	requestUrl: URL,
	{ additionalHeaders = {} }: FragmentMiddlewareOptions,
): http.OutgoingHttpHeaders {
	const headers = { ...request.headers };
	for (const name of HANDSHAKE_CONNECTION_HEADERS) delete headers[name];
	return {
		...headers,
		// Firefox sends `keep-alive, Upgrade`
		connection: 'Upgrade',
		'x-forwarded-proto': request.headers['x-forwarded-proto'] || requestUrl.protocol.slice(0, -1),
		'x-forwarded-host': request.headers['x-forwarded-host'] || requestUrl.host,
		...Object.fromEntries(new Headers(additionalHeaders)),
		'sec-fetch-dest': 'empty',
		'x-fragment-mode': 'embedded',
	};
}

/** Passes everything that arrives on one socket to the other, until both are closed. */
function connect(browser: Duplex, browserHead: Buffer, fragment: Duplex, fragmentHead: Buffer) {
	for (const socket of [browser, fragment]) {
		if (socket instanceof net.Socket) {
			// a WebSocket can be idle for as long as it wants
			socket.setTimeout(0);
			// don't hold back small messages
			socket.setNoDelay(true);
		}
	}
	fragment.on('error', () => fragment.destroy());

	// what arrived together with the handshake
	if (fragmentHead.length) browser.write(fragmentHead);
	if (browserHead.length) fragment.write(browserHead);
	fragment.pipe(browser);
	browser.pipe(fragment);

	// When one side is gone, the other one still gets what was sent to it, such as the last message or the close frame
	fragment.once('close', () => endAndDestroy(browser));
	browser.once('close', () => endAndDestroy(fragment));
}

/**
 * Closes the browser's socket for good after a refusal. Nothing reads it anymore, so if the client has sent more data, the
 * socket would never notice that the client is gone, and stay open forever.
 */
function destroyOnceSent(socket: Duplex) {
	socket.once('finish', () => socket.destroy());
}

function endAndDestroy(socket: Duplex) {
	if (socket.destroyed) return;
	if (socket.writableFinished) {
		socket.destroy();
		return;
	}
	socket.once('finish', () => socket.destroy());
	socket.end();
}

/** Answers a handshake that doesn't reach a fragment. */
function refuse(socket: Duplex, status: number, fragmentId: string) {
	destroyOnceSent(socket);
	socket.end(
		`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n` +
			`X-Web-Fragment-Id: ${fragmentId}\r\n` +
			'Content-Length: 0\r\n' +
			'Connection: close\r\n\r\n',
	);
}
