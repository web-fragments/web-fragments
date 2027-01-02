import {
	fragmentIdOfDirectory,
	isInFragmentDirectory,
	RESERVED_WF_DIRECTORY,
	WF_DIRECTORY,
} from '../fragment-directory';
import {
	assertSafePattern,
	getLiteralPrefix,
	ROUTE_PATTERN_DOCS,
	toComparablePathname,
	toURLPatternInput,
} from './route-pattern';
import { urlPatternLoader } from './url-pattern';
import type { FragmentRequestType } from './request-type';

/**
 * Compiles a route pattern (or a search param value pattern) into a function that tests a string against it.
 *
 * Matches the way route patterns have always matched: case-insensitively, and with an optional trailing slash
 * (`/foo` matches `/foo/` too).
 *
 * On Node.js 22, URLPattern comes from a polyfill that the gateway middleware loads asynchronously, so the pattern is
 * compiled right away only if URLPattern is already available, and otherwise when it's first tested.
 *
 * @param pattern the pattern to compile
 * @param source where the pattern comes from, for the error that's thrown if it needs a change
 */
function compilePattern(
	pattern: string,
	source: { fragmentId: string; routePattern: string },
): (value: string) => boolean {
	const patternError = (reason: string, cause: unknown) =>
		new Error(
			`web-fragments: route pattern "${source.routePattern}" of fragment "${source.fragmentId}" needs a small change before it can be used: ${reason}. See ${ROUTE_PATTERN_DOCS}`,
			{ cause },
		);

	try {
		assertSafePattern(pattern);
	} catch (error) {
		throw patternError((error as Error).message, error);
	}

	const compile = () => {
		const URLPattern = urlPatternLoader.get();
		try {
			return new URLPattern({ pathname: `${pattern}{/}?` }, { ignoreCase: true });
		} catch (error) {
			// Runtimes don't say what's invalid
			throw patternError(
				"its syntax is wrong, or a custom regular expression in it isn't valid with the `v` flag, which needs `/` and `-` to be escaped inside `[...]`, like in `[^\\/]+`",
				error,
			);
		}
	};
	let urlPattern = urlPatternLoader.isReady() ? compile() : undefined;
	return (value) => (urlPattern ??= compile()).test({ pathname: toURLPatternInput(value) });
}

const MAX_ROUTING_WARNINGS = 100;

/** Quotes and truncates a value that comes from a request, so that it can't forge or flood the log. */
export function quote(value: string): string {
	return JSON.stringify(value.length > 100 ? `${value.slice(0, 100)}…` : value);
}

/** The parts of a request's URL that route patterns are matched with. */
interface RequestUrl {
	pathname: string;
	/** The pathname to compare with literal prefixes of route patterns, if that's possible. */
	comparablePathname?: string;
	search: string;
}

/** Whether an `endpoint` string is an `http:` or `https:` origin, with an optional trailing slash. */
export function isHttpOrigin(endpoint: string): boolean {
	return /^https?:\/\/[^/\\?#@]+\/?$/i.test(endpoint) && URL.canParse(endpoint);
}

/** Removes the username and password from an `endpoint` string, which may not be a valid URL. */
export function redactCredentials(endpoint: string): string {
	// hide everything up to the last `@`, because a password in a malformed URL can end up in any part of it
	return endpoint.replace(/^([a-z][a-z\d+.-]*:\/\/)?.*@/is, '$1***@');
}

const FRAGMENT_ID_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * Checks a fragment's id, which is also the name of the fragment's directory under `/__wf/`. Logs at most one warning.
 * `specs/fragment-urls.md` has the rules and their reasons.
 *
 * @throws if the id doesn't start with a letter or digit, because directories such as `/__wf/_/` are reserved
 */
function checkFragmentId(fragmentId: string) {
	if (!/^[a-z0-9]/i.test(fragmentId)) {
		throw new Error(
			`Web Fragments gateway: the fragment id ${quote(fragmentId)} must start with a letter or digit.` +
				' Other names under "/__wf/" are reserved for Web Fragments.',
		);
	}

	const labels = fragmentId.split('.');
	const isValid =
		fragmentId.length <= 253 && labels.every((label) => label.length <= 63 && FRAGMENT_ID_LABEL.test(label));
	if (!isValid) {
		console.warn(
			`\x1b[33m Web Fragments gateway warning: the fragment id ${quote(fragmentId)} is not valid. Use lowercase` +
				' letters, digits, "-" and ".", like in a domain name: each part between dots starts and ends with a letter or' +
				' digit and has at most 63 characters, and the whole id has at most 253. This will be an error in 1.0. \x1b[0m',
		);
	} else if (labels.length === 1) {
		console.warn(
			`\x1b[33m Web Fragments gateway warning: the fragment id ${quote(fragmentId)} needs a domain, such as` +
				` "com.example.${fragmentId}". This will be an error in 1.0.` +
				' See https://web-fragments.dev/documentation/naming-fragments \x1b[0m',
		);
	}
}

/**
 * Warns about a route pattern under `/__wf/`, unless it's in the fragment's own directory. A pattern in `routes` is new
 * API with nothing to stay compatible with, so it throws instead.
 */
function warnAboutPatternInWfDirectory(
	fragmentId: string,
	routePattern: string,
	pathnamePattern: string,
	throwError: boolean,
) {
	if (!pathnamePattern.startsWith(WF_DIRECTORY)) return;

	let problem: string;
	if (!isInFragmentDirectory(pathnamePattern) || pathnamePattern.startsWith(RESERVED_WF_DIRECTORY)) {
		problem =
			'is for urls that are reserved for Web Fragments: files directly in "/__wf/", and everything under "/__wf/_/".' +
			` Use the fragment's own directory instead, "/__wf/${fragmentId}/", which needs no pattern.`;
	} else if (fragmentIdOfDirectory(pathnamePattern) !== fragmentId) {
		problem =
			'has no effect. Requests under "/__wf/<fragmentId>/" go to the fragment with that id, so use the directory\'s' +
			' name as the `fragmentId`, or remove the pattern if another fragment has that id.';
	} else {
		return;
	}
	if (throwError) {
		throw new TypeError(
			`Web Fragments gateway: the route pattern ${quote(routePattern)} in \`routes\` of fragment ${quote(fragmentId)}` +
				` ${problem}`,
		);
	}
	console.warn(
		`\x1b[33m Web Fragments gateway warning: the route pattern ${quote(routePattern)} of fragment` +
			` ${quote(fragmentId)} ${problem} This will be an error in 1.0. \x1b[0m`,
	);
}

/** The keys of `FragmentConfig#routes`. */
const ROUTE_TYPES = ['navigations', 'assets'] as const;
type RouteType = (typeof ROUTE_TYPES)[number];

const ROUTES_DOCS = 'https://web-fragments.dev/documentation/gateway/#routes';

/**
 * Which patterns a request of each type is matched with. See specs/request-routing.md.
 *
 * Page loads and the fragment's html use `routes.navigations`; everything else uses `routes.assets`. A fragment that
 * still uses `routePatterns` matches every type with them, as before `routes` existed.
 */
function routeTypeOf(requestType: FragmentRequestType | undefined): RouteType | undefined {
	switch (requestType) {
		case undefined:
			return undefined;
		case 'navigation':
		case 'iframe':
		case 'soft-navigation':
		case 'fragment-page':
			return 'navigations';
		case 'data':
		case 'asset':
			return 'assets';
	}
}

/**
 * Whether a pathname pattern matches every path, such as `/:_*`, `/*` or `/:path+`.
 *
 * Nothing says who made an asset request, so such a pattern in `routes.assets` would take the files of the app shell and
 * of every other fragment.
 */
function isCatchAllPattern(pathnamePattern: string): boolean {
	return /^\/?(\*|\(\.\*\)|:[\p{L}\p{N}_$]+(\(\.\*\)[*+]?|[*+]))\/?$/u.test(pathnamePattern);
}

/**
 * Checks the `routes` and `routePatterns` of a fragment's config, and warns that `routePatterns` is deprecated.
 *
 * @throws a `TypeError` if the config has both, if `routes` has an unknown key or isn't a list of strings, or if an
 *   `assets` pattern matches every path
 */
function checkRoutes(fragmentConfig: FragmentConfig) {
	const { fragmentId, routes, routePatterns } = fragmentConfig;

	if (routes !== undefined && routePatterns !== undefined) {
		throw new TypeError(
			`Web Fragments gateway: the config of fragment ${quote(fragmentId)} has both \`routes\` and the deprecated` +
				` \`routePatterns\`. Use only \`routes\`. See ${ROUTES_DOCS}`,
		);
	}

	if (routes !== undefined) {
		if (typeof routes !== 'object' || routes === null || Array.isArray(routes)) {
			throw new TypeError(
				`Web Fragments gateway: \`routes\` in the config of fragment ${quote(fragmentId)} must be an object,` +
					` such as \`{ navigations: ['/shop/:_*'] }\`. See ${ROUTES_DOCS}`,
			);
		}
		for (const [key, patterns] of Object.entries(routes)) {
			if (!(ROUTE_TYPES as readonly string[]).includes(key)) {
				throw new TypeError(
					`Web Fragments gateway: \`routes\` in the config of fragment ${quote(fragmentId)} has an unknown key` +
						` ${quote(key)}. It can have \`navigations\` and \`assets\`. See ${ROUTES_DOCS}`,
				);
			}
			if (patterns !== undefined && (!Array.isArray(patterns) || patterns.some((p) => typeof p !== 'string'))) {
				throw new TypeError(
					`Web Fragments gateway: \`routes.${key}\` in the config of fragment ${quote(fragmentId)} must be a list of` +
						` route patterns, such as \`['/shop/:_*']\`. See ${ROUTES_DOCS}`,
				);
			}
		}
		for (const pattern of routes.assets ?? []) {
			// a search pattern narrows the pattern down, whatever its path
			const [pathnamePattern, searchPattern] = pattern.split('?');
			if (searchPattern === undefined && isCatchAllPattern(pathnamePattern)) {
				throw new TypeError(
					`Web Fragments gateway: the pattern ${quote(pattern)} in \`routes.assets\` of fragment ${quote(fragmentId)}` +
						' matches every path, so it would take the files of the app shell and of all other fragments. Serve the' +
						` fragment's files from its own directory, "/__wf/${fragmentId}/", which needs no pattern. See ${ROUTES_DOCS}`,
				);
			}
		}
	}

	if (routePatterns !== undefined) {
		console.warn(
			`\x1b[33m Web Fragments gateway warning: the \`routePatterns\` property in the config of fragment` +
				` ${quote(fragmentId)} is deprecated and will be removed in 1.0. Use \`routes\` instead, see` +
				' https://web-fragments.dev/documentation/gateway#migrating-from-routepatterns \x1b[0m',
		);
	}
}

/** A compiled route pattern, and which requests it applies to. */
interface Route {
	matches: (url: RequestUrl) => boolean;
	fragment: FragmentConfig;
	/** The lists of `routes` that the pattern is in, or `undefined` for a `routePatterns` entry, which applies to all. */
	routeTypes?: Set<RouteType>;
}

export class FragmentGateway {
	private fragmentConfigs: Map<string, FragmentConfig> = new Map();
	#routes: Route[] = [];
	#piercingStyles?: string;
	#routingWarnings = new Set<string>();
	// The last lookup. The Node middleware matches a request before handing it to the web middleware, which matches it
	// again right away, so remembering one result saves matching every fragment request twice.
	#lastMatch?: {
		urlPath: string;
		requestFragmentId?: string;
		requestType?: FragmentRequestType;
		fragment: FragmentConfig | null;
	};

	constructor(config?: FragmentGatewayConfig) {
		if (config?.prePiercingStyles) {
			this.#piercingStyles = config.prePiercingStyles;
			console.warn(
				"\x1b[31m You're using the deprecated `prePiercingStyles` property" +
					` in the fragment gateway config. Please use \`piercingStyles\` instead. \x1b[0m`,
			);
		} else {
			this.#piercingStyles = config?.piercingStyles ?? '';
		}
	}

	get piercingStyles() {
		return this.#piercingStyles;
	}

	/**
	 * Registers a fragment in the gateway worker so that it can be integrated
	 * with the gateway worker.
	 *
	 * @param fragmentConfig Configuration object for the fragment.
	 */
	registerFragment(fragmentConfig: FragmentConfig) {
		checkFragmentId(fragmentConfig.fragmentId);
		checkRoutes(fragmentConfig);

		if (this.fragmentConfigs.has(fragmentConfig.fragmentId)) {
			console.warn(
				`\x1b[33m Web Fragments gateway warning: a fragment with the id ${quote(fragmentConfig.fragmentId)} is already` +
					' registered, so this registration is ignored. Give each fragment an id of its own. This will be an error in' +
					' 1.0. \x1b[0m',
			);
			return;
		}

		if (fragmentConfig.upstream && !fragmentConfig.endpoint) {
			throw new Error(
				"\x1b[31m You're using the deprecated `upstream` property" +
					` in the fragment config for fragment with id "${fragmentConfig.fragmentId}".` +
					' Please use `endpoint` config property instead. \x1b[0m',
			);
		}

		// a getter is not read here, because its value may not be available until the first request
		const descriptor = Object.getOwnPropertyDescriptor(fragmentConfig, 'endpoint');
		const isGetter = descriptor ? descriptor.get !== undefined : 'endpoint' in fragmentConfig;
		const endpoint: unknown = descriptor?.value;
		if (!isGetter && (endpoint === undefined || (typeof endpoint === 'string' && !isHttpOrigin(endpoint)))) {
			const actual = endpoint === undefined ? 'undefined' : `"${redactCredentials(endpoint)}"`;
			console.warn(
				`\x1b[31m Warning: The endpoint of fragment "${fragmentConfig.fragmentId}" must be an origin, such as` +
					` "https://shop.example.com", but it's ${actual}.` +
					' The gateway adds the path and query of each request itself. To send requests to a different path,' +
					' use an endpoint function. This will be an error in 1.0. \x1b[0m',
			);
		}

		const { nestedIframeLoadTimeout } = fragmentConfig;
		if (
			nestedIframeLoadTimeout !== undefined &&
			!(typeof nestedIframeLoadTimeout === 'number' && nestedIframeLoadTimeout > 0)
		) {
			throw new Error(
				`Web Fragments: the nestedIframeLoadTimeout of fragment "${fragmentConfig.fragmentId}" must be a positive ` +
					`number of milliseconds, or Infinity to always wait for its nested iframes, but it's ` +
					`${String(nestedIframeLoadTimeout)}.`,
			);
		}

		if (fragmentConfig.onSsrFetchError) {
			console.warn(
				"\x1b[31m You're using the deprecated `onSsrFetchError` property" +
					` in the fragment config for fragment with id "${fragmentConfig.fragmentId}".` +
					' Please use `onEndpointFetchError` instead. `onSsrFetchError` will be removed in 1.0. \x1b[0m',
			);
			fragmentConfig.onEndpointFetchError ??= fragmentConfig.onSsrFetchError;
		}

		if (fragmentConfig.iframeHeaders) {
			console.warn(
				"\x1b[31m You're using the deprecated `iframeHeaders` property" +
					` in the fragment config for fragment with id "${fragmentConfig.fragmentId}".` +
					' Please use `fragmentRealmHeaders` instead. `iframeHeaders` will be removed in 1.0. \x1b[0m',
			);
		}

		// TODO: defensively deep clone the config object, but preserve any functions or property getters

		// default to true
		fragmentConfig.piercing ??= true;

		// not copied to `fragmentRealmHeaders`: an app may spread this config into another one with its own `iframeHeaders`
		const headersOption = fragmentConfig.fragmentRealmHeaders ? 'fragmentRealmHeaders' : 'iframeHeaders';
		const fragmentRealmHeaders = fragmentConfig[headersOption];
		if (fragmentRealmHeaders) {
			// normalize header name casing to HTTP-Header-Case (e.g. Content-Type, Sec-Fetch-Dest, etc.)
			fragmentConfig[headersOption] = Object.fromEntries(
				Object.entries(fragmentRealmHeaders).map(([key, value]) => [
					key.split('').reduce((acc, char) => {
						if (acc === '') {
							return char.toUpperCase();
						} else if (acc.endsWith('-')) {
							return acc + char.toUpperCase();
						}
						return acc + char.toLowerCase();
					}, ''),
					value,
				]),
			);
		}

		this.fragmentConfigs.set(fragmentConfig.fragmentId, fragmentConfig);
		this.#lastMatch = undefined;

		// create a reverse mapping of route patterns to fragment configs
		// used for lookup when finding a route match.
		// Each pattern is compiled once, also when it's in more than one list of `routes`
		const patterns = new Map<string, Set<RouteType> | undefined>();
		if (fragmentConfig.routes) {
			for (const routeType of ROUTE_TYPES) {
				for (const pattern of fragmentConfig.routes[routeType] ?? []) {
					patterns.set(pattern, (patterns.get(pattern) ?? new Set()).add(routeType));
				}
			}
		} else {
			for (const pattern of fragmentConfig.routePatterns ?? []) patterns.set(pattern, undefined);
		}

		patterns.forEach((routeTypes, routePattern) => {
			const [pathnamePattern, searchPattern] = routePattern.split('?');

			warnAboutPatternInWfDirectory(fragmentConfig.fragmentId, routePattern, pathnamePattern, routeTypes !== undefined);

			const source = { fragmentId: fragmentConfig.fragmentId, routePattern };

			const pathMatcher = compilePattern(pathnamePattern, source);
			const literalPrefix = getLiteralPrefix(pathnamePattern);

			// The search params that a request must have, and the patterns that their decoded values must match
			const searchParamMatchers = [...new URLSearchParams(searchPattern)].map(
				([key, valuePattern]) => [key, compilePattern(valuePattern, source)] as const,
			);

			const searchMatcher = (search: string) => {
				// If there is no search param pattern rule in the route pattern, match the request
				if (!searchParamMatchers.length) return true;

				// Only match the request if all search params match their patterns
				const searchParams = new URLSearchParams(search);
				return searchParamMatchers.every(([key, matches]) => matches(searchParams.get(key) || ''));
			};

			const matches = ({ pathname, comparablePathname, search }: RequestUrl) => {
				// Most patterns don't match a request, and comparing text is many times faster than URLPattern
				if (comparablePathname !== undefined && !comparablePathname.startsWith(literalPrefix)) return false;
				return pathMatcher(pathname) && searchMatcher(search);
			};

			this.#routes.push({ matches, fragment: fragmentConfig, routeTypes });
		});
	}

	/**
	 * Whether a request names a fragment id in its `X-Web-Fragment-Id` header that isn't registered, and gets a `404`
	 * for it. `matchRequestToFragment()` returns null for such a request, as for one that the app shell serves, so the
	 * middleware asks this to tell the two apart. See specs/request-routing.md, rule 9.
	 *
	 * Only calls and soft navigations carry the header, and requests under `/__wf/<fragmentId>/` go by their path. While a
	 * fragment uses the deprecated `routePatterns`, such requests are routed by their path instead, with a warning, as
	 * before `routes` existed, so that no app breaks on upgrade.
	 *
	 * @internal
	 */
	isUnknownFragmentRequest(pathname: string, requestFragmentId?: string, requestType?: FragmentRequestType): boolean {
		return (
			requestFragmentId !== undefined &&
			(requestType === 'data' || requestType === 'soft-navigation') &&
			!isInFragmentDirectory(pathname) &&
			!this.fragmentConfigs.has(requestFragmentId) &&
			![...this.fragmentConfigs.values()].some((fragment) => fragment.routePatterns !== undefined)
		);
	}

	/**
	 * Returns the fragment registered with this id, whatever its route patterns.
	 *
	 * @internal
	 */
	getFragment(fragmentId: string): FragmentConfig | undefined {
		return this.fragmentConfigs.get(fragmentId);
	}

	/**
	 * Finds the fragment that should serve a request. The rules, and the reasons for them, are in
	 * specs/request-routing.md.
	 *
	 * 1. Under `/__wf/<fragmentId>/`, that's the fragment with this id.
	 * 2. A `fetch()` or `XMLHttpRequest` call (`requestType` is `'data'`) whose `X-Web-Fragment-Id` header names a fragment
	 *    that doesn't use the deprecated `routePatterns` goes to that fragment, whatever its path.
	 * 3. Any other request is matched by its path and search params: page loads, iframes and the fragment's html with
	 *    `routes.navigations`, everything else with `routes.assets`, and with `routePatterns` for both. When several
	 *    fragments match, the one named by the `X-Web-Fragment-Id` header wins, otherwise the one registered first. If
	 *    the header names none of them, a warning is logged once.
	 *
	 * @param urlPath the request's pathname and search, for example `/foo?bar=baz`
	 * @param requestFragmentId the value of the request's `X-Web-Fragment-Id` header, if any
	 * @param requestType the type of the request, see `identifyRequestType()`. Without it, the request is matched with
	 *   all patterns of a fragment, and the header only breaks ties.
	 * @returns the config of the matched fragment, or null if the request should be served by the app shell, or if it
	 *   names a fragment that isn't registered, which the middleware answers with a 404
	 */
	matchRequestToFragment(
		urlPath: string,
		requestFragmentId?: string,
		requestType?: FragmentRequestType,
	): FragmentConfig | null {
		const last = this.#lastMatch;
		if (
			last &&
			last.urlPath === urlPath &&
			last.requestFragmentId === requestFragmentId &&
			last.requestType === requestType
		) {
			return last.fragment;
		}

		const fragment = this.#findFragment(urlPath, requestFragmentId, requestType);
		this.#lastMatch = { urlPath, requestFragmentId, requestType, fragment };
		return fragment;
	}

	#findFragment(urlPath: string, requestFragmentId?: string, requestType?: FragmentRequestType): FragmentConfig | null {
		// TODO: path matching needs to take pattern specificity into account
		// such that more specific patterns are matched before less specific ones
		//   e.g. given route patterns `['/:accountId', '/:accountId/workers']` and a request path of `/abc123/workers/foo`,
		//   the matched pattern should be `/:accountId/workers` since it is the more specific pattern.
		const [pathname, search = ''] = urlPath.split('?');
		const namedFragment = requestFragmentId === undefined ? undefined : this.getFragment(requestFragmentId);

		// No route pattern applies in a fragment's directory, so that no fragment can serve the files of another one
		if (isInFragmentDirectory(pathname)) {
			const owner = this.getFragment(fragmentIdOfDirectory(pathname) ?? '') ?? null;
			if (requestType === 'data' && owner && namedFragment) this.#warnAboutSiblingCall(namedFragment, owner, pathname);
			return owner;
		}

		// A request that names an unknown fragment gets a 404 from the middleware, see isUnknownFragmentRequest(). While a
		// fragment uses routePatterns, it's routed by its path instead, with a warning. Only calls and soft navigations
		// carry the header
		if (this.isUnknownFragmentRequest(pathname, requestFragmentId, requestType)) return null;
		const requestTypeWithHeader = requestType === 'data' || requestType === 'soft-navigation';
		const unknownId = requestFragmentId !== undefined && !namedFragment && requestTypeWithHeader;
		if (unknownId) {
			this.#warnOnce(
				`unknown:${requestFragmentId}`,
				`a request for ${quote(pathname)} names fragment ${quote(requestFragmentId)} in its X-Web-Fragment-Id header,` +
					" but no fragment is registered with this id. It's routed by its path instead, and may not reach the" +
					' fragment. Register a fragment for every `fragment-id` that is used in a page. Once no fragment uses' +
					' `routePatterns`, and in 1.0, it will be a 404.',
			);
		}

		// A fragment's own fetch() and XMLHttpRequest calls belong to it, whatever their path, as on its own server.
		// Fragments with the deprecated routePatterns keep routing their calls by path
		if (requestType === 'data' && namedFragment && namedFragment.routePatterns === undefined) return namedFragment;

		const routeType = routeTypeOf(requestType);
		const url = { pathname, comparablePathname: toComparablePathname(pathname), search };
		const matchedFragments = [
			...new Set(
				this.#routes
					.filter((route) => (!routeType || !route.routeTypes || route.routeTypes.has(routeType)) && route.matches(url))
					.map((route) => route.fragment),
			),
		];

		if (!matchedFragments.length) return null;

		// if the request doesn't name a fragment, return the first matching fragment config
		if (requestFragmentId === undefined) return matchedFragments[0];

		const namedMatch = matchedFragments.find((fragment) => fragment.fragmentId === requestFragmentId);
		if (namedMatch) return namedMatch;

		// The request names a fragment that doesn't match its path. That's expected when the id isn't registered with the
		// gateway, for example a second <web-fragment> instance of a fragment, so with a single match there's no doubt.
		// With several matches, fall back to the first one for backwards compatibility, but warn, since the request
		// may well be served by the wrong fragment.
		if (matchedFragments.length > 1 && !unknownId) {
			const candidates = matchedFragments.map((fragment) => `"${fragment.fragmentId}"`).join(', ');
			this.#warnOnce(
				`ambiguous:${requestFragmentId}:${candidates}`,
				`a request for ${quote(urlPath)} names fragment ${quote(requestFragmentId)} in its X-Web-Fragment-Id` +
					` header, but the route patterns of fragments ${candidates} match its path, and none of them has that id.` +
					` It's served by "${matchedFragments[0].fragmentId}", the first one registered.`,
			);
		}
		return matchedFragments[0];
	}

	/**
	 * Warns, once per pair, about a fragment's call into another fragment's directory: fragments should not send
	 * requests to each other. One app that's registered under two ids, with the same endpoint, knows only one directory,
	 * so its calls are fine. Files that `<script>` and `<link>` load carry no header, so they never get here.
	 */
	#warnAboutSiblingCall(caller: FragmentConfig, owner: FragmentConfig, pathname: string) {
		if (caller === owner || caller.endpoint === owner.endpoint) return;
		this.#warnOnce(
			`sibling:${caller.fragmentId}:${owner.fragmentId}`,
			`the fragment ${quote(caller.fragmentId)} requested ${quote(pathname)}, which belongs to the fragment` +
				` ${quote(owner.fragmentId)}. Fragments should not send requests to each other. This will be a 400 in 1.0.`,
		);
	}

	/**
	 * Logs a warning about the routing of a request, once per `key`.
	 *
	 * Requests control the keys, so after MAX_ROUTING_WARNINGS distinct keys, further warnings are dropped rather than
	 * remembered.
	 */
	#warnOnce(key: string, message: string) {
		if (this.#routingWarnings.has(key) || this.#routingWarnings.size >= MAX_ROUTING_WARNINGS) return;
		this.#routingWarnings.add(key);

		console.warn(`\x1b[33m Web Fragments gateway warning: ${message} \x1b[0m`);

		if (this.#routingWarnings.size === MAX_ROUTING_WARNINGS) {
			console.warn(
				`\x1b[33m Web Fragments gateway warning: logged ${MAX_ROUTING_WARNINGS} routing warnings,` +
					' further ones are suppressed. \x1b[0m',
			);
		}
	}
}

/**
 * Configuration object for the registration of a fragment in the app's gateway worker.
 */
export interface FragmentConfig {
	/**
	 * Unique Id for the fragment. Requests under `/__wf/<fragmentId>/` go to this fragment.
	 *
	 * It has lowercase letters, digits, `-` and `.`, like a domain name: each part between dots starts and ends with a
	 * letter or digit and has at most 63 characters, and the whole id has at most 253. To keep it unique, start it with a
	 * domain that you control, in reverse order, or with `test.` in demos and tests. An id that breaks these rules logs a
	 * warning, or throws an error if it doesn't start with a letter or digit. In 1.0, it will always throw.
	 *
	 * @example 'com.example.cart'
	 */
	fragmentId: string;

	/**
	 * Whether the fragment should be pierced into the app shell on the server-side by the fragment gateway.
	 *
	 * Defaults to true.
	 */
	piercing?: boolean;

	/**
	 * Styles to apply to the fragment before it gets pierced, their purpose
	 * is to style the fragment in such a way to make it look as close as possible
	 * to the final pierced view (so that the piercing operation can look seamless).
	 *
	 * For best results they should use the following selector:
	 * :not(web-fragment) > web-fragment-host[fragment-id="fragmentId"]
	 */
	piercingClassNames?: string[];

	/**
	 * @deprecated use `piercingClassNames` instead
	 *
	 */
	prePiercingClassNames?: string[];

	/**
	 * The urls that this fragment serves outside its own directory, `/__wf/<fragmentId>/`, by the type of request. Every
	 * request under that directory goes to the fragment without a pattern, and so do the fragment's own `fetch()` and
	 * `XMLHttpRequest` calls, whatever their path, because `<web-fragment>` tags them with the fragment's id.
	 *
	 * - `navigations`: pages that show the fragment. A page load of one of these urls gets the app shell with the fragment
	 *   pierced into it, and `<web-fragment>` loads the fragment's html from them.
	 * - `assets`: the fragment's scripts, styles, images, fonts and other files outside its directory, whoever requests
	 *   them. Requests that can't say which fragment made them, such as a Web Worker's `fetch()`, use these patterns too.
	 *
	 * There's no list for data requests, because a fragment's calls say which fragment made them, in the
	 * `X-Web-Fragment-Id` header. A config without `routes` is valid too: the fragment then gets only the requests for
	 * its directory and its own `fetch()` and `XMLHttpRequest` calls.
	 *
	 * A pattern uses the [URL Pattern syntax](https://developer.mozilla.org/en-US/docs/Web/API/URL_Pattern_API#pattern_syntax)
	 * for the path, optionally followed by `?` and search params whose values are patterns too, for example
	 * `/search?q=:term`. Patterns match case-insensitively, and a path matches with or without a trailing slash.
	 *
	 * Some patterns require special care. Most of them because a crafted request path could make them so slow to match that
	 * it degrades the performance of the gateway or stalls it, which is a denial-of-service (DoS) attack. They throw an
	 * error until they're written slightly differently. For example, if several parameters in a path segment can match any
	 * text, keep the first one from matching the text between them:
	 *
	 * ```ts
	 * routes: { navigations: ['/flights/:from([^\\/\\-]+)-:to'] }, // instead of '/flights/:from-:to'
	 * ```
	 *
	 * See https://web-fragments.dev/documentation/gateway#route-patterns for all of them, why they need it, and how
	 * to write them. An `assets` pattern that matches every path, such as `/:_*`, throws too: it would take the files of
	 * the app shell and of all other fragments.
	 *
	 * Patterns are matched with the built-in `URLPattern` API. Node.js 22 doesn't have it, so there the gateway middleware
	 * loads the optional `urlpattern-polyfill` peer dependency, which must be installed (`npm install urlpattern-polyfill`).
	 * Node.js 24+, Cloudflare Workers, Deno and Bun don't need it.
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.shop',
	 * 	endpoint: 'https://shop.example.com',
	 * 	// its files and apis are in /__wf/com.example.shop/, so only its pages need a pattern
	 * 	routes: { navigations: ['/shop/:_*'] },
	 * });
	 * ```
	 */
	routes?: {
		navigations?: string[];
		assets?: string[];
	};

	/**
	 * @deprecated Use `routes` instead. `routePatterns` will be removed in 1.0.
	 *
	 * `routePatterns: X` routes the same requests as `routes: { navigations: X, assets: X }`, except that with `routes`,
	 * the fragment's own `fetch()` and `XMLHttpRequest` calls reach the fragment whatever their path. A config can't have
	 * both.
	 */
	routePatterns?: string[];

	/**
	 * Where the fragment is served from. The gateway uses it for every request that it routes to this fragment.
	 *
	 * Either the origin of the fragment application, such as `https://shop.example.com`, without a path, query, hash or
	 * credentials. The gateway adds the path and query of each request.
	 *
	 * Or a function that is called for each request, and returns one of these, or a promise of it:
	 *
	 * - a string: the origin to send this request to. The gateway adds the path and query of the request.
	 * - a `Request`: the gateway sends it, with its url, method, headers and body. Build it from the received request to
	 *   send the visitor's headers, such as cookies, too.
	 * - a `Response`: the answer to the request. A function compatible with the standard
	 *   [Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API) works as it is.
	 *
	 * A string sends the visitor's headers, including cookies. To hold one back, delete it from the received request:
	 * `request.headers.delete('cookie')`. The gateway's own headers, such as `x-forwarded-host` and the middleware's
	 * `additionalHeaders`, are sent with a string and with a `Request`.
	 *
	 * Pick an origin that depends on the request from a list you control. Otherwise a visitor could make the gateway
	 * send requests to any server.
	 *
	 * @example
	 * A string: choose the origin for each request.
	 * ```ts
	 * endpoint: (request) => (request.headers.get('x-beta') ? 'https://beta.example.com' : 'https://shop.example.com'),
	 * ```
	 *
	 * @example
	 * A `Request`: change the path. In a Service Worker, a request with a body needs `body: await request.blob()`, see
	 * https://web-fragments.dev/documentation/gateway/#endpoint-functions
	 * ```ts
	 * endpoint: (request) => {
	 * 	const { pathname, search } = new URL(request.url);
	 * 	return new Request(new URL(`/apps/cart${pathname}${search}`, 'https://shop.example.com'), request);
	 * },
	 * ```
	 */
	endpoint:
		| string
		| ((request: Request, init?: RequestInit) => string | Request | Response | Promise<string | Request | Response>);

	/**
	 * @deprecated use `endpoint` instead
	 */
	upstream?: string;

	/**
	 * An optional list of fragment response headers to append to the combined response from the fragment gateway created by piercing the fragment into the host response.
	 *
	 * The headers are copied from the fragment response that is pierced, or from the `onEndpointFetchError` response when that is pierced instead.
	 * A listed header that this response doesn't have isn't added.
	 *
	 * When a fragment endpoint fails and there is no `onEndpointFetchError`, the gateway's default error message keeps the
	 * listed headers of the endpoint's response, on a pierced page and on a soft navigation. For example, list `set-cookie`
	 * if the endpoint ends a session with it when it answers with a 401. Headers that describe the body that the message
	 * replaces, such as `content-type` and `etag`, aren't kept.
	 *
	 * The `x-web-fragment` and `x-web-fragment-*` headers are reserved for the gateway, so they are never forwarded.
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.cart',
	 * 	// ...
	 * 	forwardFragmentHeaders: ['set-cookie', 'server-timing'],
	 * });
	 * ```
	 */
	forwardFragmentHeaders?: string[];

	/**
	 * Makes the fragment's named iframes (iframes with a `name` attribute) frames of the page, so that third-party scripts
	 * that look their iframes up by name, such as Stripe.js, work inside the fragment.
	 *
	 * Browsers leave iframes inside a shadow root, and so inside a fragment, out of `window.frames`. With this option, a
	 * named iframe that the fragment inserts is moved into the light DOM of `<web-fragment>` and rendered in place through
	 * a `<slot>`. This changes how the fragment sees the iframe (its parent, its styles, queries), so it's off by default.
	 * See https://web-fragments.dev/documentation/reframing#iframes-inside-a-fragment
	 *
	 * - `true`: expose named iframes; the code for it is loaded only for this fragment.
	 * - `false`: don't, and don't warn about named cross-origin iframes.
	 * - unset (default): don't, but warn in the console once if the fragment loads a named cross-origin iframe.
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.checkout',
	 * 	// ...
	 * 	exportNamedIframes: true, // the checkout uses Stripe.js
	 * });
	 * ```
	 */
	exportNamedIframes?: boolean;

	/**
	 * How long the `load` event of a fragment waits for each of its nested iframes, in milliseconds.
	 *
	 * Like in a document, a fragment's `load` event fires once the iframes in its html have loaded. But a page can't tell
	 * an iframe that is slow from one that never loads, for example because its server refuses the connection. So the
	 * fragment stops waiting for a nested iframe after this time, while the iframe continues to load.
	 *
	 * See https://web-fragments.dev/documentation/reframing#nested-iframes-and-the-load-event
	 *
	 * Must be a positive number, or `Infinity` to wait without a limit.
	 *
	 * @default 10_000
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.reports',
	 * 	// ...
	 * 	nestedIframeLoadTimeout: 30_000, // the embedded reports are slow to load
	 * });
	 * ```
	 */
	nestedIframeLoadTimeout?: number;

	/**
	 * Headers for the fragment realm, the JavaScript realm that the fragment's scripts run in. For example, a
	 * `Content-Security-Policy` here applies to these scripts. The headers are added to the gateway's response for the
	 * document that the realm belongs to, and replace the gateway's own headers of the same name.
	 *
	 * They don't apply to the fragment's own responses, or to iframes in its content. To pass headers of the fragment's
	 * response on to the page, use `forwardFragmentHeaders`.
	 *
	 * That document is loaded in a hidden same-origin iframe, so an `X-Frame-Options` header here must allow it:
	 * `SAMEORIGIN` works, and `DENY` doesn't.
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.cart',
	 * 	// ...
	 * 	fragmentRealmHeaders: { 'Content-Security-Policy': "script-src 'self'" }, // applies to the fragment's scripts
	 * });
	 * ```
	 */
	fragmentRealmHeaders?: Record<string, string>;

	/**
	 * @deprecated use `fragmentRealmHeaders` instead. `iframeHeaders` will be removed in 1.0.
	 */
	iframeHeaders?: FragmentConfig['fragmentRealmHeaders'];

	/**
	 * Handler/Fallback to apply when a request to the fragment's `endpoint` fails.
	 * It allows the gateway to serve the provided fallback response instead of an error response straight
	 * from the server.
	 *
	 * It is called when the fragment endpoint answers a document request or a soft navigation with a 4xx or 5xx status,
	 * and when the endpoint can't be reached, for any request. Check the request's `sec-fetch-dest` header to tell
	 * document requests from others. There is no app shell to embed the response into for other requests, so there the
	 * response is served as is, whatever `overrideResponse` says.
	 *
	 * Asset and data requests always get the endpoint's own 4xx or 5xx response.
	 *
	 * Without an `onEndpointFetchError`, the gateway serves a default error message, the same one on a pierced page and
	 * on a soft navigation. In `development` mode it has the details of the failure, in `production` mode it's generic.
	 * It keeps only the headers of the endpoint's response that are listed in `forwardFragmentHeaders`.
	 *
	 * @param req the request sent to the fragment
	 * @param failedRes the failed response (with a 4xx or 5xx status) or the thrown error
	 * @returns the response to use instead of the fragment's response
	 *
	 * @example
	 * ```ts
	 * gateway.registerFragment({
	 * 	fragmentId: 'com.example.cart',
	 * 	// ...
	 * 	onEndpointFetchError: () => ({
	 * 		response: new Response('<p>The cart is unavailable.</p>', { headers: { 'content-type': 'text/html' } }),
	 * 	}),
	 * });
	 * ```
	 */
	onEndpointFetchError?: (
		req: Request,
		failedResOrError: Response | Error,
	) => EndpointFetchErrorResponse | Promise<EndpointFetchErrorResponse>;

	/**
	 * @deprecated use `onEndpointFetchError` instead. `onSsrFetchError` will be removed in 1.0.
	 */
	onSsrFetchError?: FragmentConfig['onEndpointFetchError'];
}

export interface EndpointFetchErrorResponse {
	response: Response;
	overrideResponse?: boolean;
}

export interface FragmentGatewayConfig {
	piercingStyles?: string;
	/**
	 * @deprecated use `piercingStyles` instead
	 */
	prePiercingStyles?: string;
}

export interface FragmentMiddlewareOptions {
	additionalHeaders?: HeadersInit;
	/**
	 * Pass `'development'` while you develop your app, to see on the page why a fragment failed to load, and which
	 * `<web-fragment>` elements the gateway can't pierce.
	 *
	 * Don't use it in production: the details include the fragment's endpoint, the body of its error response and stack
	 * traces, and every visitor can see them. In production mode visitors see a generic message instead.
	 *
	 * @example
	 * getWebMiddleware(gateway, { mode: import.meta.env.DEV ? 'development' : 'production' });
	 *
	 * @default 'production'
	 */
	mode?: 'production' | 'development';
	/**
	 * Serve the reframed stub document to every iframe request that matches a fragment, as older gateways did,
	 * instead of only to the hidden iframe of `<web-fragment>`, which marks its request with `?__wf=reframed`.
	 *
	 * An older `<web-fragment>` doesn't mark its iframe request, so it fails to load behind a newer gateway. Turn this
	 * on while host pages with an older `<web-fragment>` may still be running, for example while a deployment rolls out
	 * or while old pages stay cached. While it's on, an iframe that a fragment embeds to show one of its own pages stays
	 * blank, as it did before.
	 *
	 * @deprecated A temporary compatibility option for version skew, which will be removed in 1.0.
	 */
	stubAllIframes?: boolean;
}
