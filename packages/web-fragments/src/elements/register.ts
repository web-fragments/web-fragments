import { WebFragment } from './web-fragment';
import { WebFragmentHost } from './web-fragment-host';

const elements = [
	['web-fragment', WebFragment],
	['web-fragment-host', WebFragmentHost],
] as const;

/**
 * Register the web fragment elements
 *
 * Safe to call more than once: elements this copy of the library already registered are skipped.
 */
export function initializeWebFragments() {
	for (const [name, constructor] of elements) {
		const registered = window.customElements.get(name);

		if (!registered) {
			window.customElements.define(name, constructor);
		} else if (registered !== constructor) {
			console.warn(
				`WebFragments: <${name}> is already defined by another copy of web-fragments, so this copy can't register ` +
					`its own. Fragments will be handled by the copy that registered first. Make sure the application loads a ` +
					`single copy of web-fragments.`,
			);
		}
	}
}
