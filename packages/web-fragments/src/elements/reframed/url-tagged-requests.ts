import { fragmentIdOfDirectory, tagUrl, WF_DIRECTORY, type TaggedRequestKind, type UrlTagging } from '../../url-tag';

export type FragmentUrlTag = {
	fragmentId: string;
	tagging: UrlTagging;
	/** Where the fragment's WebSockets connect to directly. Set only if the gateway runs in a Service Worker. */
	webSocketOrigin?: string | null;
};

/**
 * Names the fragment in the urls of its same-origin WebSocket, EventSource and sendBeacon() requests, if the fragment's
 * `urlTagging` config asks for it. These can't carry the X-Web-Fragment-Id header, so without the tag the gateway only
 * knows their path. See url-tag.ts.
 *
 * The fragment doesn't see the tag: `url` returns the url it asked for. Requests to other origins, and those to a
 * directory under /__wf/, which already names its owner, stay as they are.
 *
 * A gateway in a Service Worker never sees WebSocket handshakes. There, the fragment's WebSockets connect to its own
 * server directly, without a tag.
 *
 * Web Workers have their own globals, which aren't patched: https://github.com/web-fragments/web-fragments/issues/447
 *
 * @param getUrlTag returns the fragment's tag. The gateway's response sets it after these patches are applied, but before
 * any of the fragment's scripts run.
 * @returns a getter for the fragment's `navigator`
 */
export function patchUrlTaggedRequests(
	iframeWindow: Window & typeof globalThis,
	mainWindow: Window,
	getUrlTag: () => FragmentUrlTag | undefined,
): { getNavigator: () => Navigator } {
	/** Returns the url to request and the url as the fragment sees it, or null if the request should stay as it is. */
	function tagRequest(url: unknown, kind: TaggedRequestKind): { tagged: string; requested: string } | null {
		const urlTag = getUrlTag();
		if (!urlTag) return null;

		let requested: URL;
		try {
			requested = new URL(url as string, iframeWindow.location.href);
			if (kind === 'ws') {
				// the WebSocket constructor accepts http(s) urls, and relative ones
				requested.protocol = requested.protocol.replace(/^http/, 'ws');
			}
		} catch {
			// an invalid url: let the original API report the error
			return null;
		}

		const pageProtocol = mainWindow.location.protocol;
		const sameOriginProtocol = kind === 'ws' ? pageProtocol.replace(/^http/, 'ws') : pageProtocol;
		if (requested.host !== mainWindow.location.host || requested.protocol !== sameOriginProtocol) return null;

		if (kind === 'ws' && urlTag.webSocketOrigin) {
			const directoryId = fragmentIdOfDirectory(requested.pathname);
			// another fragment's directory
			if (directoryId !== null && directoryId !== urlTag.fragmentId) return null;
			const direct = urlTag.webSocketOrigin.replace(/^http/, 'ws') + requested.pathname + requested.search;
			return { tagged: direct, requested: requested.href };
		}

		if (requested.pathname.startsWith(WF_DIRECTORY)) return null;
		return {
			tagged: tagUrl(requested, urlTag.fragmentId, urlTag.tagging, kind).href,
			requested: requested.href,
		};
	}

	/** Makes `new WebSocket(url, ...)` or `new EventSource(url, ...)` request the tagged url. */
	function patchConstructor(name: 'WebSocket' | 'EventSource', kind: TaggedRequestKind) {
		const NativeConstructor = iframeWindow[name] as { new (...args: unknown[]): object; prototype: object };
		const requestedUrls = new WeakMap<object, string>();

		// A proxy keeps the constructor's name, length, constants and errors, and subclasses work
		const ReframedConstructor = new Proxy(NativeConstructor, {
			construct(target, args, newTarget) {
				// without arguments, the native constructor throws
				const request = args.length ? tagRequest(args[0], kind) : null;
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

	patchConstructor('WebSocket', 'ws');
	patchConstructor('EventSource', 'http');

	// The fragment uses the main window's navigator, which the host and the other fragments use too, so sendBeacon()
	// can't be patched there. Fragments with urlTagging get a proxy of it.
	let navigatorProxy: Navigator | undefined;
	function createNavigatorProxy(): Navigator {
		const navigator = mainWindow.navigator;
		// keeps navigator.share === navigator.share
		const boundMethods = new Map<Function, Function>();

		function sendBeacon(url: string | URL, ...rest: [data?: BodyInit | null]): boolean {
			const request = arguments.length ? tagRequest(url, 'http') : null;
			return Reflect.apply(navigator.sendBeacon, navigator, request ? [request.tagged, ...rest] : [...arguments]);
		}

		return new Proxy(navigator, {
			get(target, property) {
				if (property === 'sendBeacon') return sendBeacon;
				// native getters and methods only work on the real navigator
				const value = Reflect.get(target, property, target);
				if (typeof value !== 'function' || property === 'constructor') return value;
				if (!boundMethods.has(value)) boundMethods.set(value, value.bind(target));
				return boundMethods.get(value);
			},
			set: (target, property, value) => Reflect.set(target, property, value, target),
		});
	}

	return {
		getNavigator: () => (getUrlTag() ? (navigatorProxy ??= createNavigatorProxy()) : mainWindow.navigator),
	};
}
