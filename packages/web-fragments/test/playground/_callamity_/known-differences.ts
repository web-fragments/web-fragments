import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc, toJsonc } from '../../wpt/known-failures.ts';
import { causes, type CauseId } from './causes.ts';

/** How the fragment gets into the app shell, with the same names as in web-platform-tests. */
export const modes = ['pierced', 'fetched'] as const;
export type Mode = (typeof modes)[number];

/** The differences of one scenario by cause, for example `missing Cart#render`. */
export type Differences = Partial<Record<CauseId, string[]>>;
/** A file in `known-differences/`: the scenarios that don't run as they do without Web Fragments. */
export type KnownDifferences = Record<string, Differences>;

const DIRECTORY = path.join(import.meta.dirname, 'known-differences');

const describe = (mode: Mode) => `\
Known differences of the playground's scenarios: what their fragments do differently from the same page without Web
Fragments, when the fragment is ${mode === 'pierced' ? 'pierced into the app shell' : 'fetched by <web-fragment>, without piercing'}.

Each scenario has its differences by cause (see causes.ts):
- missing: a function call that only happens without Web Fragments
- extra: a function call that only happens with Web Fragments
- replaced: another function is called instead

Compare them with \`PIERCING=${mode === 'pierced'} pnpm compare-executions\`. Generated with \`--update\`, which also writes this
comment. By hand, only change a cause. How it works: packages/web-fragments/test/playground/_callamity_/README.md`;

export function readKnownDifferences(mode: Mode): KnownDifferences {
	const known: KnownDifferences = parseJsonc(readFileSync(path.join(DIRECTORY, `${mode}.jsonc`), 'utf8'));
	for (const cause of Object.values(known).flatMap(Object.keys)) {
		if (!Object.hasOwn(causes, cause)) throw new Error(`causes.ts has no "${cause}", but ${mode}.jsonc uses it`);
	}
	return known;
}

export function writeKnownDifferences(mode: Mode, known: KnownDifferences) {
	mkdirSync(DIRECTORY, { recursive: true });
	const sorted = Object.fromEntries(Object.entries(known).sort(([a], [b]) => (a < b ? -1 : 1)));
	writeFileSync(path.join(DIRECTORY, `${mode}.jsonc`), toJsonc(describe(mode), sorted));
}

/** Returns the scenarios that can't be compared, with the reason. This file is written by hand. */
export function readSkipped(): Record<string, string> {
	return parseJsonc(readFileSync(path.join(DIRECTORY, 'skipped.jsonc'), 'utf8'));
}

/** Returns how what Callamity found differs from what's known. */
export function findChanges(known: Differences | undefined, found: string[]) {
	const listed = Object.values(known ?? {}).flat();
	return { added: without(found, listed), fixed: without(listed, found) };
}

/** Returns what to remember about a scenario. A difference keeps its cause, so that causes can be corrected by hand. */
export function updateDifferences(known: Differences | undefined, found: string[]): Differences | undefined {
	const { added } = findChanges(known, found);
	const updated: Differences = {};
	let rest = found;
	for (const [cause, differences] of Object.entries(known ?? {}) as [CauseId, string[]][]) {
		const left = without(differences, without(differences, rest));
		rest = without(rest, left);
		if (left.length) updated[cause] = left;
	}
	if (added.length) updated.uninvestigated = [...(updated.uninvestigated ?? []), ...added];
	return Object.keys(updated).length ? updated : undefined;
}

/** The items that aren't in the other list, or that are there less often. */
function without(items: string[], others: string[]): string[] {
	const rest = [...others];
	return items.filter((item) => {
		const index = rest.indexOf(item);
		if (index >= 0) rest.splice(index, 1);
		return index < 0;
	});
}
