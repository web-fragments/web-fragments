/**
 * Default styles inside a fragment's shadow root, for the elements that stand in for html, head and body.
 *
 * The display defaults live in a cascade layer. Unlayered rules beat every layer regardless of specificity,
 * so unlayered defaults would override app styles that live in a layer (e.g. a utility class on <body> from
 * a CSS framework that uses @layer). This <style> is the first stylesheet in the shadow root, so the layer is
 * declared first and loses to every app layer.
 *
 * The layer is named `web-fragments-defaults` rather than `web-fragments`: all @layer blocks with the same
 * name in a scope merge into one layer, so an app that declares a layer with our name would mix its rules
 * into ours. A name that says what it holds is unlikely to be picked by an app.
 *
 * `wf-head { display: none; }` stays unlayered on purpose: no app style should be able to reveal the
 * fragment's head content.
 *
 * The gateway keeps its own copy (src/gateway/default-styles.ts) so that each build entry stays self-contained;
 * a gateway test asserts that both copies match.
 */
export const WF_DOCUMENT_STYLES =
	'@layer web-fragments-defaults { wf-document, wf-html, wf-body { display: block; } }wf-head { display: none; }';
