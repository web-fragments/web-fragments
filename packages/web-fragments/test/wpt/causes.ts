import type { Outcome } from './outcome.ts';

/**
 * Why tests fail as a fragment.
 *
 * - `gap`: something that we want to fix
 * - `wont-fix`: something that we decided not to fix, for example because the fix would slow down every fragment. It
 *   needs a `reason`, and still counts against the score.
 */
export type Cause = {
	title: string;
	status: 'gap' | 'wont-fix';
	/** Number of the GitHub issue, or of the pull request that fixes it. */
	issue?: number;
	reason?: string;
	/** Recognizes the cause of a failure that isn't in the known failures yet. */
	matches?: (failure: { message: string; outcome: Outcome; source: string }) => boolean;
};

export const causes = {
	'named-access': {
		title: "Elements with an id or name aren't global variables",
		status: 'gap',
		issue: 469,
	},
	'nested-iframe-stub': {
		title: 'Iframes that show another page of the same fragment stay empty',
		status: 'gap',
		issue: 232,
	},
	'host-realm-objects': {
		title: "Elements, events and DOM errors belong to the host realm's constructors",
		status: 'gap',
		issue: 470,
	},
	'document-write': {
		title: "document.write() and document.open() don't work",
		status: 'gap',
		issue: 456,
	},
	'custom-element-registry': {
		title: "Custom elements in the HTML, in innerHTML and in clones aren't upgraded",
		status: 'gap',
		issue: 471,
	},
	'implied-html-head-body': {
		title: 'document.body and document.head are wrong if the HTML leaves out these tags',
		status: 'gap',
		issue: 472,
	},
	'content-security-policy': {
		title: "The fragment's own Content Security Policy is ignored",
		status: 'gap',
		issue: 488,
	},
	'inline-event-handlers': {
		title: 'onclick="…" attributes and javascript: links run in the host realm',
		status: 'gap',
		issue: 473,
	},
	'window-open': {
		title: "A fragment in a popup has no window.opener and can't close itself",
		status: 'gap',
		issue: 474,
	},
	'window-events': {
		title: "window.addEventListener() misses the fragment's own error, hashchange and other events",
		status: 'gap',
		issue: 401,
	},
	'window-parent-top': {
		title: "window.parent and window.top are the app shell's window",
		status: 'gap',
		issue: 231,
	},
	'initial-iframe-window': {
		title: "What a script sets on an iframe's window before the iframe has loaded is lost",
		status: 'gap',
		issue: 468,
	},
	'window-frames': {
		title: "window.length and window.frames don't contain the fragment's iframes",
		status: 'gap',
		issue: 475,
	},
	selection: {
		title: "getSelection() doesn't see the selection in the fragment",
		status: 'gap',
		issue: 476,
	},
	'default-stylesheet-visible': {
		title: 'document.styleSheets starts with a style sheet of Web Fragments',
		status: 'gap',
		issue: 477,
	},
	'navigation-api': {
		title: "location.hash, history and navigation don't see each other's changes",
		status: 'gap',
		issue: 478,
	},
	'nested-iframe-parent': {
		title: "window.parent of an iframe in a fragment is the app shell's window",
		status: 'gap',
		issue: 232,
	},
	'hash-target': {
		title: "Links to #ids don't scroll, and :target doesn't match",
		status: 'gap',
		issue: 479,
	},
	'window-event-handler-properties': {
		title: 'window.onresize, document.onclick and <body onload> are never called',
		status: 'gap',
		issue: 480,
	},
	'document-node': {
		title: "document.contains(), childNodes, evaluate() and observe(document) don't see the fragment's DOM",
		status: 'gap',
		issue: 481,
	},
	'customized-built-ins': {
		title: 'createElement() ignores the is option',
		status: 'gap',
		issue: 482,
	},
	'document-properties': {
		title: 'document.forms, images, links, scripts and dir describe the hidden iframe',
		status: 'gap',
		issue: 483,
	},
	'load-events': {
		title: 'The load event fires too early, and pageshow never fires',
		status: 'gap',
		issue: 467,
	},
	'scripts-run-after-parsing': {
		title: 'Scripts of a pierced fragment run after its whole HTML is parsed',
		status: 'gap',
		issue: 467,
	},
	'script-copies': {
		title: 'Scripts run as copies, so later changes to a script element are ignored',
		status: 'gap',
		issue: 455,
	},
	'in-order-scripts': {
		title: 'Scripts that are inserted with async = false run out of order',
		status: 'gap',
		issue: 467,
	},
	'get-elements-by': {
		title: 'getElementsByName(), getElementsByTagName() and getElementById() differ from the native functions',
		status: 'gap',
		issue: 484,
	},
	'svg-scripts': {
		title: 'Scripts in an SVG run in the host realm, or not at all',
		status: 'gap',
		issue: 453,
	},
	viewport: {
		title: 'scrollTo(), scrollY and elementFromPoint() act on the hidden iframe',
		status: 'gap',
		issue: 479,
	},
	'owner-document': {
		title: "ownerDocument of a new element is the app shell's document",
		status: 'gap',
		issue: 485,
	},
	'scripts-escape-to-host': {
		title: 'Scripts that are inserted in unusual ways run in the host realm',
		status: 'gap',
		issue: 454,
	},
	'stylesheets-in-shadow-root': {
		title: 'CSS for body, html and :root, @font-face and @property have no effect',
		status: 'gap',
		issue: 486,
	},
	'patched-function-bugs': {
		title: 'Patched functions differ from the native ones in details, such as event.currentTarget',
		status: 'gap',
		issue: 468,
	},
	'shadow-root-limits': {
		title: 'Features that need a whole document: quirks mode, <frameset> and some form features',
		status: 'gap',
		issue: 468,
	},
	'performance-entries': {
		title: "performance has no paint entries and misses the page's resources",
		status: 'gap',
		issue: 468,
	},
	'response-content-headers': {
		title: 'The charset and Content-Language of the response are ignored',
		status: 'gap',
		issue: 468,
	},
	'events-in-shadow-tree': {
		title: 'window.event is undefined, and event.target changes after the event',
		status: 'gap',
		issue: 468,
	},
	'base-element': {
		title: '<base href> is ignored',
		status: 'gap',
		issue: 241,
	},
	'default-body-margin': {
		title: "<body> doesn't have the browsers' default margin of 8px",
		status: 'gap',
		issue: 468,
	},
	uninvestigated: {
		title: 'Not investigated yet',
		status: 'gap',
	},
} satisfies Record<string, Cause>;

export type CauseId = keyof typeof causes;

/** Returns the first cause that recognizes a failure. */
export function findCause(message: string, outcome: Outcome, source: string): CauseId {
	for (const [id, cause] of Object.entries(causes) as [CauseId, Cause][]) {
		if (cause.matches?.({ message: message || outcome.errors.join('\n'), outcome, source })) return id;
	}
	return 'uninvestigated';
}
