import { execFileSync } from 'node:child_process';
import { causes, type Cause, type CauseId } from '../../../../packages/web-fragments/test/wpt/causes.ts';
import { parseJsonc, type KnownFailures } from '../../../../packages/web-fragments/test/wpt/known-failures.ts';
import { calculateScore } from '../../../../packages/web-fragments/test/wpt/score.ts';
import { areas, type Area } from '../../../../packages/web-fragments/test/wpt/suite.ts';

const areaTitles: Record<Area, string> = {
	dom: 'DOM',
	events: 'Events and focus',
	scripts: 'Script execution',
	'web-components': 'Custom elements and shadow DOM',
	parsing: 'HTML parsing and serialization',
	html: 'HTML elements, attributes and web APIs',
	navigation: 'Location, history and windows',
	iframes: 'Iframes inside a fragment',
	selection: 'Selection',
	css: 'CSSOM and observers',
};

// CI checks that these files say exactly what happens, so the numbers on the site are always those of the current code
const files = import.meta.glob<string>(
	'../../../../packages/web-fragments/test/wpt/known-failures/chromium/pierced/*.jsonc',
	{ eager: true, import: 'default', query: '?raw' },
);
const knownFailures = Object.entries(files).map(([file, source]) => ({
	area: file.replace(/^.*\/|\.jsonc$/g, '') as Area,
	failures: parseJsonc(source) as KnownFailures,
}));

export const total = calculateScore(knownFailures.map(({ failures }) => failures));

export const scoreByArea = knownFailures
	.map(({ area, failures }) => ({
		title: areaTitles[area],
		directories: areas[area] as readonly string[],
		...calculateScore([failures]),
	}))
	.sort((a, b) => b.score - a.score);

export const scoreByCause = Object.entries(total.causes)
	.map(([id, { tests, loss }]) => ({ ...(causes[id as CauseId] as Cause), tests, loss }))
	.sort((a, b) => b.loss - a.loss);

export const wptCommit = execFileSync('git', ['rev-parse', 'HEAD:third_party/wpt'], { encoding: 'utf8' }).trim();
