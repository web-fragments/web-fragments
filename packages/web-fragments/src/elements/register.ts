import { WebFragment } from './web-fragment';
import { WebFragmentHost } from './web-fragment-host';
import { setDebugEnabled } from './debug';

/**
 * Options for {@link initializeWebFragments}.
 */
export interface WebFragmentsOptions {
	/**
	 * Enables runtime diagnostics, such as a one-time console warning when a fragment uses a `Document`
	 * API that hasn't been audited for reframed fragments yet.
	 *
	 * Defaults to `false` in the published package. Turn it on during development to surface gaps in
	 * the virtualization layer as actionable warnings instead of silent misbehavior.
	 */
	debug?: boolean;
}

/**
 * Register the web fragment elements
 *
 * @param options library options, see {@link WebFragmentsOptions}
 */
export function initializeWebFragments(options: WebFragmentsOptions = {}) {
	if (options.debug !== undefined) {
		setDebugEnabled(options.debug);
	}

	window.customElements.define('web-fragment', WebFragment);
	window.customElements.define('web-fragment-host', WebFragmentHost);
}
