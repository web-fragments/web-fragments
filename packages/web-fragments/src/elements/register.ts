import { WebFragment } from './web-fragment';
import { WebFragmentHost } from './web-fragment-host';

const elements = [
	['web-fragment', WebFragment],
	['web-fragment-host', WebFragmentHost],
] as const;

/**
 * Register the web fragment elements
 *
 * Safe to call more than once: elements this copy of the library already registered are skipped. If either element
 * name is already defined by something else, most likely another copy of web-fragments, this copy registers neither
 * element and logs a warning, so a `<web-fragment>` is never paired with a `<web-fragment-host>` from another copy.
 */
export function initializeWebFragments() {
	const definedElsewhere = elements.filter(([name, constructor]) => {
		const registered = window.customElements.get(name);
		return registered && registered !== constructor;
	});

	if (definedElsewhere.length) {
		const names = definedElsewhere.map(([name]) => `<${name}>`).join(' and ');
		console.warn(
			`WebFragments: ${names} is already defined by something else, most likely another copy of web-fragments, so ` +
				`this copy registers neither of its elements and fragments are handled by the existing definitions. ` +
				`Make sure the application loads a single copy of web-fragments.`,
		);
		return;
	}

	for (const [name, constructor] of elements) {
		if (!window.customElements.get(name)) {
			window.customElements.define(name, constructor);
		}
	}
}
