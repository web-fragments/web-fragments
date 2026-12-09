/**
 * Library-wide debug flag, set via `initializeWebFragments({ debug })`.
 *
 * Diagnostics must be gated at runtime rather than with `import.meta.env.DEV`: that constant is
 * resolved when this package is built, so a dev-only branch never reaches applications that install
 * web-fragments from npm. Running the library from source (e.g. the playground) keeps debug on by default.
 */
let debugEnabled: boolean = import.meta.env.DEV;

export function setDebugEnabled(enabled: boolean): void {
	debugEnabled = enabled;
}

export function isDebugEnabled(): boolean {
	return debugEnabled;
}
