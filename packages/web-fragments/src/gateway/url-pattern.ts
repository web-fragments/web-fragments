/**
 * Provides the URLPattern constructor that route patterns are matched with.
 *
 * Node.js 24+, Cloudflare Workers, Deno and Bun have URLPattern built in. Node.js 22 doesn't, so there the gateway loads
 * the `urlpattern-polyfill` package, an optional peer dependency that only Node.js 22 users need to install.
 * TODO: drop the polyfill once Node.js 22 is no longer supported.
 */

/** The part of the URLPattern API that route patterns use. */
export type URLPatternConstructor = new (
	input: { pathname: string },
	options: { ignoreCase: boolean },
) => { test(input: { pathname: string }): boolean };

const NO_URLPATTERN = 'web-fragments: this runtime has no URLPattern (Node.js 22 and older).';
const UPGRADE = 'or upgrade to Node.js 24+, which has URLPattern built in.';

export function createURLPatternLoader(
	importPolyfill: () => Promise<{ URLPattern: unknown }>,
	getNative: () => URLPatternConstructor | undefined = () =>
		(globalThis as { URLPattern?: URLPatternConstructor }).URLPattern,
) {
	let polyfill: URLPatternConstructor | undefined;
	let loading: Promise<void> | undefined;
	let loadError: Error | undefined;
	let preloaded = false;

	return {
		/**
		 * Loads the polyfill if this runtime has no URLPattern.
		 *
		 * @returns undefined if URLPattern can be used right away, otherwise a promise that resolves once it can, or
		 *   rejects with an actionable error if the polyfill isn't installed
		 */
		load(): Promise<void> | undefined {
			if (getNative() || polyfill) return undefined;
			return (loading ??= importPolyfill().then(
				(module) => {
					// The polyfill's type declarations lack the options argument, which it does support.
					polyfill = module.URLPattern as URLPatternConstructor;
				},
				(cause) => {
					loadError = new Error(`${NO_URLPATTERN} Run \`npm install urlpattern-polyfill\`, ${UPGRADE}`, { cause });
					throw loadError;
				},
			));
		},

		/**
		 * Starts loading the polyfill if this runtime has no URLPattern, and logs an error, once, if it can't be loaded.
		 *
		 * Called when a middleware is created, so that a missing polyfill shows up at startup, not on the first request.
		 */
		preload(): void {
			if (preloaded) return;
			preloaded = true;
			this.load()?.catch((error) => {
				// the app may have set a global URLPattern in the meantime
				if (!this.isReady()) console.error(error);
			});
		},

		/** Whether `get()` returns a URLPattern constructor rather than throwing. */
		isReady(): boolean {
			return Boolean(getNative() || polyfill);
		},

		/** Returns the URLPattern constructor, or throws an actionable error if there is none (yet). */
		get(): URLPatternConstructor {
			const urlPattern = getNative() ?? polyfill;
			if (urlPattern) return urlPattern;
			if (loadError) throw loadError;
			throw new Error(
				`${NO_URLPATTERN} Route patterns are matched once the gateway middleware has loaded the urlpattern-polyfill` +
					" package. To match requests without the middleware, install urlpattern-polyfill and `import 'urlpattern-polyfill'`" +
					` before matching, ${UPGRADE}`,
			);
		},
	};
}

// The specifier is built at runtime so that bundlers leave this import alone: apps for runtimes with URLPattern built in
// don't get the polyfill bundled in.
const POLYFILL_MODULE = ['urlpattern-polyfill', 'urlpattern'].join('/');

export const urlPatternLoader = createURLPatternLoader(
	() => import(/* @vite-ignore */ /* webpackIgnore: true */ POLYFILL_MODULE),
);
