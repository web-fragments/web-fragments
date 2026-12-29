/** A difference between a fragment and the same page without Web Fragments that we know about. */
export interface KnownDifference {
	/** Why the executions differ, and whether that's a bug. */
	reason: string;
	/** What Callamity finds, as `run.ts` prints it. It has to match exactly. */
	findings: string[];
	/** Only with, or only without piercing. Both by default. */
	piercing?: boolean;
}

const INLINE_MODULE: KnownDifference = {
	reason:
		'Not a difference: Web Fragments adds a line of its own to inline module scripts, and Callamity takes the result for another script.',
	findings: ['missing (top level)', 'extra (top level)'],
	piercing: false,
};

const EVENT_METHODS: KnownDifference = {
	reason:
		"A bug: addEventListener(), removeEventListener() and dispatchEvent() are properties of the fragment's window itself, but natively it inherits them, so Zone.js finds three more names there.",
	findings: ['extra getOnEventNames › filter((name) => …)'],
};

/**
 * The scenarios whose fragments don't run as they do without Web Fragments. A fix has to remove its entry, and a new
 * entry needs a reason.
 */
export const KNOWN_DIFFERENCES: Record<string, KnownDifference[]> = {
	'reframed-deferred-scripts': [INLINE_MODULE],
	'reframed-view-transitions': [
		{
			reason: "Intended: a fragment's document isn't rendered, so its view transitions are skipped.",
			findings: ['replaced startViewTransition(() => …)', 'replaced update'],
		},
	],
	'script-loading': [INLINE_MODULE],
	'script-run-once': [
		{
			reason: "A bug: a script that gets its textContent after it's inserted doesn't run.",
			findings: ['missing (top level)'],
		},
	],
	'web-components': [
		{
			reason: "A bug: a custom element in the fragment's html isn't upgraded when the fragment defines it.",
			findings: ['missing (anonymous class)#connectedCallback'],
		},
	],
	'zone-js': [
		EVENT_METHODS,
		{
			reason: 'Not investigated yet: the fragment adds more event listeners through Zone.js.',
			findings: ['extra makeAddListener › return function () {…}'],
		},
	],
	'zone-js-host': [EVENT_METHODS],
};

/** The scenarios that can't be compared, and why. */
export const NOT_COMPARABLE: Record<string, string> = {
	'dom-isolation': 'has no scripts',
	'duplicate-fragment-ids': 'has no scripts',
	'layered-styles': 'has no scripts',
	'fragment-x-frame-options-deny': "the fragment can't load on purpose",
	'reframed-deferred-scripts-errors': "has scripts with syntax errors on purpose, which can't be recorded",
	'service-worker-composition': 'runs the gateway in a Service Worker',
	'service-worker-gateway': 'runs the gateway in a Service Worker',
};
