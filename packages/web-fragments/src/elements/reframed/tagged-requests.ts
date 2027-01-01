import { fragmentIdOfDirectory, WF_DIRECTORY } from '../../fragment-directory';
import { tagUrl, type RequestTagging } from '../../request-tag';

export type FragmentRequestTag = {
	fragmentId: string;
	tagging: RequestTagging;
	/** Where the fragment's WebSockets and beacons go directly. Set only if the gateway runs in a Service Worker. */
	directEndpoint?: string | null;
};

/**
 * Names the fragment in the urls of its same-origin WebSocket, EventSource and sendBeacon() requests. These can't carry the
 * X-Web-Fragment-Id header, so without the tag the gateway only knows their path. See request-tag.ts.
 *
 * The fragment doesn't see the tag: `url` returns the url it asked for. Requests to other origins, and those to a
 * directory under /__wf/, which already names its owner, stay as they are.
 *
 * A gateway in a Service Worker never sees WebSocket handshakes, nor the beacons that Firefox sends while the user leaves
 * the page. There, the fragment's WebSockets and beacons go to its own server directly, without a tag.
 *
 * Web Workers have their own globals, which aren't patched: https://github.com/web-fragments/web-fragments/issues/447
 *
 * @param getRequestTag returns the fragment's tag. The gateway's response sets it after these patches are applied, but before
 * any of the fragment's scripts run.
 * @returns a getter for the fragment's `navigator`
 */
export function patchTaggedRequests(
	iframeWindow: Window & typeof globalThis,
	mainWindow: Window,
	getRequestTag: () => FragmentRequestTag | undefined,
): { getNavigator: () => Navigator } {
	/** Returns the url to request and the url as the fragment sees it, or null if the request should stay as it is. */
	function tagRequest(
		url: unknown,
		isWebSocket: boolean,
		canGoDirectly: boolean,
	): { tagged: string; requested: string; isDirect: boolean } | null {
		const requestTag = getRequestTag();
		if (!requestTag) return null;

		let requested: URL;
		try {
			requested = new URL(url as string, iframeWindow.location.href);
			if (isWebSocket) {
				// the WebSocket constructor accepts http(s) urls, and relative ones
				requested.protocol = requested.protocol.replace(/^http/, 'ws');
			}
		} catch {
			// an invalid url: let the original API report the error
			return null;
		}

		const pageProtocol = mainWindow.location.protocol;
		const sameOriginProtocol = isWebSocket ? pageProtocol.replace(/^http/, 'ws') : pageProtocol;
		if (requested.host !== mainWindow.location.host || requested.protocol !== sameOriginProtocol) return null;

		if (canGoDirectly && requestTag.directEndpoint) {
			const directoryId = fragmentIdOfDirectory(requested.pathname);
			// another fragment's directory
			if (directoryId !== null && directoryId !== requestTag.fragmentId) return null;
			const origin = isWebSocket ? requestTag.directEndpoint.replace(/^http/, 'ws') : requestTag.directEndpoint;
			const direct = origin + requested.pathname + requested.search;
			return { tagged: direct, requested: requested.href, isDirect: true };
		}

		if (requested.pathname.startsWith(WF_DIRECTORY)) return null;
		return {
			tagged: tagUrl(requested, requestTag.fragmentId, requestTag.tagging).href,
			requested: requested.href,
			isDirect: false,
		};
	}

	/** Makes `new WebSocket(url, ...)` or `new EventSource(url, ...)` request the tagged url. */
	function patchConstructor(name: 'WebSocket' | 'EventSource') {
		const isWebSocket = name === 'WebSocket';
		const NativeConstructor = iframeWindow[name] as { new (...args: unknown[]): object; prototype: object };
		const requestedUrls = new WeakMap<object, string>();

		// A proxy keeps the constructor's name, length, constants and errors, and subclasses work
		const ReframedConstructor = new Proxy(NativeConstructor, {
			construct(target, args, newTarget) {
				// without arguments, the native constructor throws
				const request = args.length ? tagRequest(args[0], isWebSocket, isWebSocket) : null;
				if (!request) return Reflect.construct(target, args, newTarget);
				const instance = Reflect.construct(target, [request.tagged, ...args.slice(1)], newTarget);
				requestedUrls.set(instance, request.requested);
				return instance;
			},
		});

		const nativeUrl = Object.getOwnPropertyDescriptor(NativeConstructor.prototype, 'url')!;
		Object.defineProperty(NativeConstructor.prototype, 'url', {
			...nativeUrl,
			get(this: object) {
				return requestedUrls.get(this) ?? nativeUrl.get!.call(this);
			},
		});
		Object.defineProperty(NativeConstructor.prototype, 'constructor', {
			value: ReframedConstructor,
			writable: true,
			configurable: true,
		});
		Object.defineProperty(iframeWindow, name, {
			value: ReframedConstructor,
			writable: true,
			configurable: true,
		});
	}

	patchConstructor('WebSocket');
	patchConstructor('EventSource');

	// The fragment uses the main window's navigator, which the host and the other fragments use too, so sendBeacon()
	// can't be patched there. So a fragment gets a proxy of it, which also keeps the fragment's own patches of
	// sendBeacon(), such as an analytics script's wrapper, in the fragment.
	const iframeNavigator = iframeWindow.navigator;
	let navigatorProxy: Navigator | undefined;
	function createNavigatorProxy(): Navigator {
		const navigator = mainWindow.navigator;
		// keeps navigator.share === navigator.share
		const boundMethods = new Map<Function, Function>();
		// functions that the fragment itself added, which it gets back as they are
		const addedFunctions = new WeakSet<object>();
		// looked up only once, so that a later wrapper of this function can't end up calling itself
		const originalSendBeacon = navigator.sendBeacon;

		function reframedSendBeacon(url: string | URL, ...rest: [data?: BodyInit | null]): boolean {
			const request = arguments.length ? tagRequest(url, false, true) : null;
			if (request?.isDirect) {
				// Like the fragment's WebSockets, a beacon to another origin comes from the iframe, whose Content Security Policy
				// is the fragment's. The host page's policy often allows only its own origin. An iframe that is already removed
				// can't send anything.
				if (iframeWindow.frameElement) return iframeNavigator.sendBeacon(request.tagged, ...rest);
			}
			return Reflect.apply(originalSendBeacon, navigator, request ? [request.tagged, ...rest] : [...arguments]);
		}
		// a browser can have it turned off, and fragments check for that
		const initialSendBeacon = typeof originalSendBeacon === 'function' ? reframedSendBeacon : undefined;
		let sendBeacon: unknown = initialSendBeacon;

		return new Proxy(navigator, {
			get(target, property) {
				if (property === 'sendBeacon') return sendBeacon;
				// native getters and methods only work on the real navigator
				const value = Reflect.get(target, property, target);
				if (typeof value !== 'function' || property === 'constructor' || addedFunctions.has(value)) return value;
				if (!boundMethods.has(value)) boundMethods.set(value, value.bind(target));
				return boundMethods.get(value);
			},
			set(target, property, value) {
				if (typeof value === 'function') addedFunctions.add(value);
				if (property !== 'sendBeacon') return Reflect.set(target, property, value, target);
				sendBeacon = value;
				return true;
			},
			defineProperty(target, property, descriptor) {
				if (typeof descriptor.value === 'function') addedFunctions.add(descriptor.value);
				if (property !== 'sendBeacon') return Reflect.defineProperty(target, property, descriptor);
				// a proxy can only keep plain, configurable values to itself
				if (!('value' in descriptor) || descriptor.configurable === false) return false;
				sendBeacon = descriptor.value;
				return true;
			},
			deleteProperty(target, property) {
				if (property !== 'sendBeacon') return Reflect.deleteProperty(target, property);
				sendBeacon = initialSendBeacon;
				return true;
			},
		});
	}

	return {
		getNavigator: () => (getRequestTag() ? (navigatorProxy ??= createNavigatorProxy()) : mainWindow.navigator),
	};
}
