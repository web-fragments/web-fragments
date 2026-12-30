import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { getFingerprint, openBaseline } from './baseline.ts';
import { causes, type Cause, type CauseId } from './causes.ts';
import { checkOutTests, findVersionMismatch } from './checkout.ts';
import {
	findChanges,
	hasKnownFailures,
	isNewlyUnsupported,
	modes,
	readKnownFailures,
	readSkipped,
	updateKnownFailure,
	updateSkipped,
	writeKnownFailures,
	writeSkipped,
	type KnownFailure,
	type Mode,
} from './known-failures.ts';
import { compareRuns, type Outcome } from './outcome.ts';
import { browsers, runTests, type BrowserName, type PageResult, type RunOptions } from './run.ts';
import { calculateScore } from './score.ts';
import { buildHostPatches, serveFragments, serveTests } from './server.ts';
import { areaNames, areaOf, findTests, selectTests, takeShard, wptRoot, type Area, type Test } from './suite.ts';

const usage = `Usage:
  pnpm wpt setup [--latest]       check out web-platform-tests, or its newest commit
  pnpm wpt [area|path...]         run all tests, or those of an area, a directory or a test
  pnpm wpt score                  print the score, from the known failures
  pnpm wpt fingerprint            print a hash that changes when the tests, the browser or the runner do

Areas: ${areaNames.join(', ')}

Options:
  --mode <mode>                   ${modes.join(', ')} (default: pierced). Repeat it to run several
  --browser <browser>             ${browsers.join(', ')} (default: chromium)
  --all                           also run tests that the browser itself doesn't pass, or not always
  --update                        update the known failures with the results
  --from <directory>              don't run the tests, use the results that were written there, for example by CI
  --repeat <n>                    run every test n times, to find flaky ones
  --shard <i>/<n>                 run one of n parts of the tests
  --workers <n>                   how many pages are open at the same time
  --verbose                       print why every test fails, also the known failures
`;

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		all: { type: 'boolean', default: false },
		browser: { type: 'string', default: 'chromium' },
		from: { type: 'string' },
		help: { type: 'boolean', short: 'h' },
		latest: { type: 'boolean' },
		mode: { type: 'string', multiple: true, default: ['pierced'] },
		repeat: { type: 'string', default: '1' },
		shard: { type: 'string', default: '1/1' },
		update: { type: 'boolean', default: false },
		verbose: { type: 'boolean', default: false },
		workers: { type: 'string' },
	},
});
const resultsDirectory = path.join(import.meta.dirname, 'node_modules/.wpt-results');
const browser = oneOf(browsers, options.browser);
const selectedModes = options.mode.map((mode) => oneOf(modes, mode));

if (options.help) {
	console.log(usage);
} else if (positionals[0] === 'setup') {
	checkOutTests({ latest: options.latest });
} else if (positionals[0] === 'fingerprint') {
	console.log(getFingerprint(browser));
} else if (positionals[0] === 'score') {
	for (const mode of selectedModes) printScore(browser, mode);
} else {
	await main();
	// The servers and the browsers keep some connections open. The output can be a pipe, which takes a moment.
	process.stdout.write('', () => process.exit());
}

function oneOf<T extends string>(allowed: readonly T[], value: string): T {
	if (!allowed.includes(value as T)) throw new Error(`"${value}" isn't one of ${allowed.join(', ')}.\n\n${usage}`);
	return value as T;
}

async function main() {
	const selected = selectTests(findTests().tests, positionals);
	const versionMismatch = findVersionMismatch();
	if (versionMismatch) {
		// the results of CI are always about the pinned version
		if (options.from && options.update) throw new Error(versionMismatch);
		console.log(`${versionMismatch}\n`);
	}
	const { unsupported, unstable } = readSkipped(browser);
	const skipped = new Set(options.all ? [] : [...unsupported, ...unstable]);
	const tests = selected.filter(({ url }) => !skipped.has(url));
	if (tests.length < selected.length && !options.from) {
		const count = selected.length - tests.length;
		console.log(`Skipping ${count} tests that ${browser} itself doesn't pass, or not always. Use --all to run them.`);
	}

	const results = options.from ? readOutcomes(options.from, tests) : await run(takeShard(tests, options.shard));
	if (options.update) {
		const update = [...results.values()].reduce(updateSkipped, { unsupported, unstable });
		const existing = new Set(findTests().tests.map(({ url }) => url));
		writeSkipped(browser, {
			unsupported: update.unsupported.filter((url) => existing.has(url)),
			unstable: update.unstable.filter((url) => existing.has(url)),
		});
		const added = [...update.unsupported, ...update.unstable].filter(
			(url) => !unsupported.includes(url) && !unstable.includes(url),
		);
		if (added.length) {
			console.log(
				`Skipped from now on, because ${browser} itself doesn't pass them, or not always:\n\n${added.join('\n')}\n`,
			);
		}
	}
	if (options.update) {
		// the other modes only lose the tests that are skipped now, or that don't exist anymore
		for (const mode of modes) update(mode, results.get(mode) ?? new Map());
		for (const mode of results.keys()) printScore(browser, mode);
		if (versionMismatch) console.log(`\n${versionMismatch}`);
	} else {
		for (const [mode, outcomes] of results) report(mode, outcomes);
	}
}

type Results = Map<Mode, Map<string, Outcome>>;

/** Runs the tests with and without Web Fragments, and again if a test doesn't do what's known about it. */
async function run(tests: Test[]): Promise<Results> {
	const skipped = readSkipped(browser);
	const files = await serveTests();
	const shared = { browser, workers: Number(options.workers ?? os.availableParallelism()) };
	const baselineOptions: RunOptions = { ...shared, origin: files };
	const repeat = Number(options.repeat);
	// Looking for unstable tests, or updating what's known about them, needs new results.
	const { results: stored, store } = openBaseline(browser);
	const useStored = !options.update && !options.all && repeat === 1;
	const reused = new Set(useStored ? tests.map(({ url }) => url).filter((url) => stored.has(url)) : []);
	const baseline = new Map<string, PageResult[]>(
		tests.map(({ url }) => [url, reused.has(url) ? [stored.get(url)!] : []]),
	);

	const runs = await Promise.all(
		selectedModes.map(async (mode) => {
			const known = new Map(areaNames.map((area) => [area, readKnownFailures(browser, mode, area).failures]));
			return {
				mode,
				results: new Map<string, PageResult[]>(tests.map(({ url }) => [url, []])),
				knownFailureOf: ({ area, url }: Test) => known.get(area)![url] as KnownFailure | undefined,
				options:
					mode === 'host'
						? { ...baselineOptions, initScript: await buildHostPatches() }
						: { ...shared, origin: await serveFragments(files, { piercing: mode === 'pierced' }), watchHostPage: true },
			};
		}),
	);
	const runOnce = async (selected: Test[], into: Map<string, PageResult[]>, runOptions: RunOptions) => {
		for (const [url, result] of await runTests(selected, runOptions)) into.get(url)!.push(result);
	};

	console.log(
		`Running ${tests.length} tests in ${browser} (${selectedModes.join(', ')}), ${shared.workers} at a time.`,
	);
	if (reused.size) console.log(`${reused.size} of them have a stored result from a normal page.`);
	const withoutBaseline = tests.filter(({ url }) => !reused.has(url));
	const outcomes: Results = new Map();
	for (let i = 0; i < repeat; i++) {
		await runOnce(withoutBaseline, baseline, baselineOptions);
		for (const { results, knownFailureOf, options } of runs) {
			await runOnce(tests, results, { ...options, timesOut: (test) => knownFailureOf(test)?.timesOut ?? false });
		}
	}
	for (const { mode, results, knownFailureOf, options } of runs) {
		const outcomeOf = ({ url }: Test) => compareRuns(baseline.get(url)!, results.get(url)!);
		// A test that did something new runs again with less going on, to find out if it always does that.
		for (let retry = 0; retry < 2; retry++) {
			const unexpected = tests.filter((test) => {
				const outcome = outcomeOf(test);
				const { newFailures, fixed } = findChanges(knownFailureOf(test), outcome);
				return newFailures.length > 0 || fixed.length > 0 || isNewlyUnsupported(skipped, test.url, outcome);
			});
			if (!unexpected.length) break;
			console.log(`Running ${unexpected.length} tests again (${mode}), because they did something new.`);
			const workers = Math.ceil(shared.workers / 2);
			await runOnce(unexpected, baseline, { ...baselineOptions, workers });
			await runOnce(unexpected, results, { ...options, workers });
		}
		outcomes.set(mode, new Map(tests.map((test) => [test.url, outcomeOf(test)])));
	}
	console.log(`Finished in ${Math.round(performance.now() / 1000)} seconds.\n`);
	writeOutcomes(outcomes);
	store(baseline);
	return outcomes;
}

/** Writes the results, so that they can be uploaded by CI and used with `--from`. */
function writeOutcomes(results: Results) {
	mkdirSync(resultsDirectory, { recursive: true });
	for (const [mode, outcomes] of results) {
		const file = path.join(resultsDirectory, `${browser}-${mode}-${options.shard.replace('/', '-of-')}.json`);
		writeFileSync(file, JSON.stringify(Object.fromEntries(outcomes)));
	}
}

function readOutcomes(from: string, tests: Test[]): Results {
	// pnpm runs this in another directory than the one where the user is
	const directory = path.resolve(process.env.INIT_CWD ?? '', from);
	const selected = new Set(tests.map(({ url }) => url));
	const files = readdirSync(directory, { recursive: true, encoding: 'utf8' });
	return new Map(
		selectedModes.map((mode) => {
			const ofMode = files.filter((file) => path.basename(file).startsWith(`${browser}-${mode}-`));
			if (!ofMode.length) throw new Error(`There are no results for ${browser} (${mode}) in ${directory}.`);
			const outcomes = ofMode.flatMap((file) =>
				Object.entries<Outcome>(JSON.parse(readFileSync(path.join(directory, file), 'utf8'))),
			);
			return [mode, new Map(outcomes.filter(([url]) => selected.has(url)))];
		}),
	);
}

/** Compares the results with the known failures, and fails if they differ. */
function report(mode: Mode, outcomes: Map<string, Outcome>) {
	const known = new Map(areaNames.map((area) => [area, readKnownFailures(browser, mode, area).failures]));
	const newFailures: string[] = [];
	const fixed: string[] = [];
	const flaky: string[] = [];
	const unstable: string[] = [];
	const unsupported: string[] = [];
	const skipped = readSkipped(browser);
	for (const [url, outcome] of outcomes) {
		if (options.verbose && (outcome.failed.length || outcome.leaks.length)) {
			console.log(
				`${url}: ${outcome.of - outcome.failed.length} of ${outcome.of} subtests pass, page: ${outcome.status}`,
			);
			for (const error of outcome.errors) console.log(`  ! ${error}`);
			for (const [name, message] of outcome.failed) console.log(`  ✗ ${name}${reason(message)}`);
			for (const leak of outcome.leaks) console.log(`  ✗ leak: ${leak}`);
		}
		// `--all` also runs these, and whether they pass says nothing
		if (skipped.unstable.includes(url)) continue;
		const knownFailure = known.get(areaOf(url)!)![url];
		const changes = findChanges(knownFailure, outcome);
		const messages = new Map(outcome.failed);
		if (changes.newFailures.length) {
			newFailures.push(url, ...changes.newFailures.map((name) => `  ✗ ${name}${reason(messages.get(name))}`));
			if (!messages.size || outcome.status !== 'ok')
				newFailures.push(`    page: ${outcome.status}${reason(outcome.errors[0])}`);
		}
		if (isNewlyUnsupported(skipped, url, outcome)) {
			unsupported.push(url, `    page: ${outcome.status}${reason(outcome.errors[0])}`);
		}
		if (changes.fixed.length) fixed.push(url, ...changes.fixed.map((name) => `  ✓ ${name}`));
		const newlyFlaky = outcome.flaky.filter(
			(name) => knownFailure?.flaky !== 'all' && !knownFailure?.flaky?.includes(name),
		);
		newlyFlaky.push(
			...outcome.flakyLeaks.filter((leak) => !knownFailure?.leaks?.includes(leak)).map((leak) => `leak: ${leak}`),
		);
		if (newlyFlaky.length) flaky.push(url, ...newlyFlaky.map((name) => `  ? ${name}`));
		if (outcome.unstable.length) unstable.push(url, ...outcome.unstable.map((name) => `  ? ${name}`));
	}

	const sections: [string, string[]][] = [
		['New failures', newFailures],
		['Tests that pass now', fixed],
		['Not supported: nothing passes without Web Fragments either', unsupported],
		['Flaky: did something else when it ran again', flaky],
		['Unstable in the browser itself, without Web Fragments. `--update` skips them from now on', unstable],
	];
	const text = sections
		.filter(([, lines]) => lines.length)
		.map(([title, lines]) => `${title}:\n\n${lines.join('\n')}\n`)
		.join('\n');
	if (text) console.log(text);

	const isExpected = !newFailures.length && !fixed.length && !unsupported.length;
	const conclusion = isExpected
		? `All ${outcomes.size} tests do what we know about them (${mode}).`
		: describeNextSteps({
				mode,
				hasNewFailures: newFailures.length > 0,
				hasFixes: fixed.length > 0,
				hasUnsupported: unsupported.length > 0,
			});
	console.log(conclusion);
	if (process.env.GITHUB_STEP_SUMMARY) {
		const details = text ? `\n\`\`\`\n${text.slice(0, 100_000)}\n\`\`\`\n` : '';
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`### web-platform-tests: ${browser}, ${mode}, part ${options.shard}\n\n${conclusion}\n${details}`,
		);
	}
	if (!isExpected) process.exitCode = 1;
}

type NextSteps = { mode: Mode; hasNewFailures: boolean; hasFixes: boolean; hasUnsupported: boolean };

/** Says what to do about results that differ from the known failures. */
function describeNextSteps({ mode, hasNewFailures, hasFixes, hasUnsupported }: NextSteps) {
	const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_REPOSITORY: repository } = process.env;
	const directory = `/tmp/wpt-results-${runId}-${attempt}`;
	const quote = (argument: string) => (/^[\w./-]+$/.test(argument) ? argument : `'${argument}'`);
	const commandOf = (...args: (string | false | undefined)[]) =>
		[
			'pnpm wpt',
			...args,
			mode !== 'pierced' && `--mode ${mode}`,
			browser !== 'chromium' && `--browser ${browser}`,
			options.all && '--all',
		]
			.filter(Boolean)
			.join(' ');
	// the known failures come from CI, because a few tests do something else on other systems
	const update = runId
		? `To update the known failures, wait until all parts of this job are finished, run this, and commit the changes. It uses the results of all parts and modes, and lists the new failures that it adds:

    gh run download ${runId} --repo ${repository} --pattern 'wpt-results-*' --dir ${directory} &&
      pnpm wpt --mode pierced --mode host --from ${directory} --update`
		: `To update the known failures, run this and commit the changes. The results of CI are better for that, if you have them, because a few tests do something else on macOS (see README.md):

    ${commandOf(...positionals.map(quote), options.from && `--from ${quote(options.from)}`, '--update')}`;
	const details = `To find out more about a test, run \`${commandOf('<test>', '--verbose')}\`.`;
	if (!areaNames.some((area) => hasKnownFailures(browser, mode, area))) {
		return `There are no known failures for ${browser} (${mode}), so this lists everything that fails. CI only compares \`pierced\` and \`host\` in Chromium. ${details}`;
	}
	return [
		`The results of web-platform-tests (${mode}) differ from the known failures.`,
		findVersionMismatch(),
		hasNewFailures &&
			`Tests fail that used to pass, see "New failures". Fix that in your change. ${details} If it can't be fixed, a maintainer has to agree before you add it to the known failures.`,
		hasFixes && 'Tests pass that used to fail, see "Tests that pass now". Nice! They have to leave the known failures.',
		hasUnsupported &&
			'Nothing was compared for some tests, see "Not supported". If you updated the browser or web-platform-tests, that can be right, and an update of the known failures skips them from now on. Otherwise, something is wrong with the runner.',
		update,
	]
		.filter(Boolean)
		.join('\n\n');
}

function reason(message: string | undefined) {
	return message ? `\n      ${message.replaceAll('\n', '\n      ')}` : '';
}

/** Updates the known failures of the tests that ran, and removes those of tests that no longer run. */
function update(mode: Mode, outcomes: Map<string, Outcome>) {
	const { unsupported, unstable } = readSkipped(browser);
	const skipped = new Set([...unsupported, ...unstable]);
	const tests = findTests().tests.filter(({ url }) => !skipped.has(url));
	const existing = new Set(tests.map(({ url }) => url));
	const added: string[] = [];
	for (const area of areaNames) {
		const urls = tests.filter((test) => test.area === area).map(({ url }) => url);
		const ran = urls.filter((url) => outcomes.has(url)).length;
		if (!hasKnownFailures(browser, mode, area) && ran < urls.length) {
			if (ran) console.log(`There are no known failures for ${area} (${mode}) yet. Run all of its tests first.`);
			continue;
		}
		const { failures } = readKnownFailures(browser, mode, area);
		for (const url of Object.keys(failures)) if (!existing.has(url)) delete failures[url];
		for (const url of urls) {
			const outcome = outcomes.get(url);
			if (!outcome) continue;
			const { newFailures } = findChanges(failures[url], outcome);
			if (newFailures.length) added.push(url, ...newFailures.map((name) => `  ✗ ${name}`));
			const updated = updateKnownFailure(failures[url], outcome, readSource(url));
			if (updated) failures[url] = updated;
			else delete failures[url];
		}
		writeKnownFailures(browser, mode, area, { tests: urls.length, failures });
	}
	if (added.length) {
		console.log(
			`New failures (${mode}). They're in the known failures now, but a maintainer has to agree before you commit them:\n\n${added.join('\n')}\n`,
		);
	}
}

function readSource(url: string) {
	const file = path.join(wptRoot, url.replace(/\?.*$/, ''));
	return readFileSync(file.replace(/\.(window|any)\.html$/, '.$1.js'), 'utf8');
}

function printScore(browser: BrowserName, mode: Mode) {
	if (!areaNames.every((area) => hasKnownFailures(browser, mode, area))) {
		console.log(`There's no score for ${browser} (${mode}), because it doesn't have known failures for every area.`);
		return;
	}
	const files = new Map<Area, ReturnType<typeof readKnownFailures>>(
		areaNames.map((area) => [area, readKnownFailures(browser, mode, area)]),
	);
	const total = calculateScore([...files.values()]);
	const row = (name: string, { tests, passing, score, gap, wontFix, flaky, leaking }: typeof total) => ({
		area: name,
		tests,
		passing,
		score: score.toFixed(1),
		gap: gap.toFixed(1),
		"won't fix": wontFix.toFixed(1),
		flaky: flaky.toFixed(1),
		leaking,
	});
	console.log(`${browser}, ${mode}`);
	console.table([...[...files].map(([area, file]) => row(area, calculateScore([file]))), row('total', total)]);
	console.table(
		(Object.entries(total.causes) as [CauseId, { tests: number; loss: number }][])
			.sort(([, a], [, b]) => b.loss - a.loss)
			.map(([id, { tests, loss }]) => ({
				cause: id,
				tests,
				'costs (points)': loss.toFixed(1),
				status: causes[id].status,
				issue: (causes[id] as Cause).issue ?? '',
			})),
	);
}
