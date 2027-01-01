/**
 * Turns the gateway's warnings about a fragment's config into errors, so that a scenario can't bring back a config that
 * Web Fragments 1.0 rejects, such as a fragment id without a domain.
 */
export function throwOnWarnings(registerFragments: () => void) {
	const { warn } = console;
	console.warn = (message: string) => {
		throw new Error(message);
	};
	try {
		registerFragments();
	} finally {
		console.warn = warn;
	}
}
