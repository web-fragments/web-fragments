import { causes as wptCauses, type Cause as WptCause } from '../../wpt/causes.ts';

/**
 * Why a fragment runs differently from the same page without Web Fragments. It's like a cause in web-platform-tests, and
 * `false-alarm` is a difference that Callamity reports, although the fragment runs correctly.
 */
type Cause = Pick<WptCause, 'title' | 'issue' | 'reason'> & { status: WptCause['status'] | 'false-alarm' };

export const causes = {
	// the same causes as in web-platform-tests
	'custom-element-registry': wptCauses['custom-element-registry'],
	uninvestigated: wptCauses.uninvestigated,

	'window-event-methods': {
		title: 'addEventListener(), removeEventListener() and dispatchEvent() are own properties of window',
		status: 'gap',
		reason:
			'Natively, window inherits them. Zone.js looks for names that start with "on", and visits three more names.',
	},
	'skipped-view-transitions': {
		title: 'View transitions are skipped',
		status: 'gap',
		issue: 532,
		reason: "The document of a fragment isn't rendered, so reframed skips the animation and only runs the update.",
	},
	'inline-module-marker': {
		title: 'Callamity takes an inline module script for another script',
		status: 'false-alarm',
		reason: 'Web Fragments adds a line of its own to these scripts. Callamity has to learn to ignore it.',
	},
	'late-script-text': {
		title: "Callamity doesn't record a script that gets its code after it was inserted",
		status: 'false-alarm',
		reason: 'The script runs in both, but only the recording with Web Fragments has it.',
	},
	'inserted-srcdoc': {
		title: "Callamity doesn't record the scripts of a srcdoc iframe that's parsed before it's inserted",
		status: 'false-alarm',
		reason: 'The scripts run in both. <web-fragment> inserts the iframes of a fetched fragment this way.',
	},
} satisfies Record<string, Cause>;

export type CauseId = keyof typeof causes;
