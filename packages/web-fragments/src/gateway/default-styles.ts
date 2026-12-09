/**
 * Default styles the gateway injects when it pierces a fragment.
 *
 * Same rationale and layer as the elements' defaults (see src/elements/default-styles.ts). This is a copy
 * rather than an import so that the gateway and elements build entries don't share a runtime chunk;
 * a gateway test asserts that both copies match.
 */

/** Styles inside the fragment's shadow root, for the elements that stand in for html, head and body. */
export const WF_DOCUMENT_STYLES =
	'@layer web-fragments-defaults { wf-document, wf-html, wf-body { display: block; } }wf-head { display: none; }';

/**
 * Styles prepended to the host document's <head>, so the layer is declared before any app layer there too.
 */
export const WF_HOST_STYLES = '@layer web-fragments-defaults { web-fragment, web-fragment-host { display: block; } }';
