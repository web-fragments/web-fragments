/**
 * Checks that the fragments of the playground execute as they do without Web Fragments. See README.md.
 *
 *     pnpm compare-executions [scenario...] [--update]
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
	findChanges,
	modes,
	readKnownDifferences,
	readSkipped,
	updateDifferences,
	writeKnownDifferences,
	type Mode,
} from './known-differences.ts';

/** The parts of Callamity's JSON report that we use. */
interface FunctionRef {
	name: string;
	location: { url: string; line: number; original?: { source: string; line: number; name?: string } };
}
interface Report {
	verdict: 'equivalent' | 'diverged' | 'inconclusive';
	notes: string[];
	/** `a` and `b` are missing if the difference is a callback without a function of the fragment in it. */
	findings: { kind: string; in: { label?: string }; path: { cause?: string }[]; a?: FunctionRef; b?: FunctionRef }[];
}

interface Result {
	scenario: string;
	mode: Mode;
	/** Why the comparison didn't work. */
	error?: string;
	/** What Callamity found, as in the known differences. */
	found: string[];
	added: string[];
	fixed: string[];
	/** Where the code of each difference is. */
	locations: Map<string, string>;
	/** Callamity's bug reports, in Markdown. */
	issues: string;
}

const PLAYGROUND = path.resolve(import.meta.dirname, '..');
const REPORTS = path.join(PLAYGROUND, 'node_modules/.wf-playground-tests/execution-comparison');

/** The scripts that only the app shell has. The preset hides the rest of Web Fragments. */
const SHELL_SCRIPTS = [
	'/assets/_callamity__index.html',
	'/assets/modulepreload-polyfill',
	'/assets/is-bound-fragment',
	'/assets/elements-',
];

/**
 * Scenarios with a `setInterval()`. A recording ends when the page is quiet, or after ten seconds, so these take much
 * longer than the others. They start first, so that nothing has to wait for them at the end.
 */
const NEVER_QUIET = ['location-and-history'];

/** Each comparison has one browser at a time. More of them don't help once they wait for the CPU. */
const CONCURRENCY = process.env.CI ? 2 : Math.max(1, Math.floor(availableParallelism() / 3));

const { positionals, values: options } = parseArgs({
	allowPositionals: true,
	options: { update: { type: 'boolean', default: false } },
});
const piercing = process.env.PIERCING;
const selectedModes = modes.filter((mode) => !piercing || mode === (piercing === 'false' ? 'fetched' : 'pierced'));
const known = Object.fromEntries(modes.map((mode) => [mode, readKnownDifferences(mode)]));

const servers: ChildProcess[] = [];
const recordings = await mkdtemp(path.join(tmpdir(), 'execution-comparison-'));
try {
	const results = await compareAll(await findScenarios(positionals));
	if (options.update) update(results);
	else if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Execution comparison\n\n${summarize(results)}\n`);
	}
	console.log(`\n${summarize(results)}`);
	const passes = ({ error, added, fixed }: Result) => !error && (options.update || !(added.length || fixed.length));
	if (!results.every(passes)) process.exitCode = 1;
} finally {
	for (const server of servers) server.kill();
	await rm(recordings, { recursive: true, force: true });
}

async function findScenarios(requested: string[]): Promise<string[]> {
	const all = (await readdir(PLAYGROUND)).filter((name) => existsSync(path.join(PLAYGROUND, name, 'fragment.html')));
	const skipped = readSkipped();
	const listed = [...requested, ...Object.keys(skipped), ...modes.flatMap((mode) => Object.keys(known[mode]))];
	const unknown = listed.filter((name) => !all.includes(name));
	if (unknown.length > 0) throw new Error(`There is no fragment.html for: ${unknown.join(', ')}`);
	return (requested.length > 0 ? requested : all).filter((name) => {
		if (name in skipped) console.log(`- ${name}: skipped. ${skipped[name]}`);
		return !(name in skipped);
	});
}

async function compareAll(scenarios: string[]): Promise<Result[]> {
	const native = await startServer('native', 'pierced');
	const shells = new Map<Mode, string>();
	for (const mode of selectedModes) {
		await rm(path.join(REPORTS, mode), { recursive: true, force: true });
		await mkdir(path.join(REPORTS, mode), { recursive: true });
		shells.set(mode, await startServer('minimal-shell', mode));
	}

	const isSlow = (scenario: string) => Number(NEVER_QUIET.includes(scenario));
	const queue = scenarios
		.toSorted((a, b) => isSlow(b) - isSlow(a))
		.flatMap((scenario) => selectedModes.map((mode) => ({ scenario, mode })));
	const results: Result[] = [];
	const work = async () => {
		for (let next = queue.shift(); next; next = queue.shift()) {
			const result = await compare(next.scenario, next.mode, native, shells.get(next.mode)!);
			results.push(result);
			console.log(describeResult(result));
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, work));
	return results.sort((a, b) => (`${a.scenario} ${a.mode}` < `${b.scenario} ${b.mode}` ? -1 : 1));
}

/** Starts the playground's server in one of the modes that only `vite.config.ts` knows, and returns its URL. */
async function startServer(viteMode: 'native' | 'minimal-shell', mode: Mode): Promise<string> {
	// Vite refuses to serve the same build twice by default.
	const args = ['preview', '--mode', viteMode, '--port', '0', '--bypass-lock'];
	const server = spawn(path.join(PLAYGROUND, 'node_modules/.bin/vite'), args, {
		cwd: PLAYGROUND,
		env: { ...process.env, PIERCING: String(mode === 'pierced'), NO_COLOR: '1' },
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	servers.push(server);
	return new Promise((resolve, reject) => {
		let output = '';
		server.stdout.on('data', (data) => {
			output += data;
			const url = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)\//.exec(output)?.[1];
			if (url) resolve(url);
		});
		server.on('error', reject);
		server.on('exit', (code) => reject(new Error(`The server for "${viteMode}" exited with code ${code}:\n${output}`)));
	});
}

async function compare(scenario: string, mode: Mode, native: string, fragment: string): Promise<Result> {
	// Everything else in this scenario belongs to its app shell.
	const pathname = scenario === 'fragment-redirects' ? '/fragment-redirects/app/redirected' : `/${scenario}/`;
	const file = path.join(REPORTS, mode, scenario);
	const result: Result = { scenario, mode, found: [], added: [], fixed: [], locations: new Map(), issues: '' };
	const { code, stdout, stderr } = await callamity([
		'compare',
		native + pathname,
		fragment + pathname,
		...['--label-a', 'native', '--label-b', 'web fragment (wf)', '--title', `${scenario} (${mode})`],
		...['--preset', 'web-fragments', ...SHELL_SCRIPTS.flatMap((script) => ['--transparent', script])],
		...['--explain', '--json', '--html', `${file}.html`, '--issues', `${file}.md`],
		...['--out', path.join(recordings, mode, scenario)],
	]);
	// 0, 1 and 3 are the verdicts.
	if (code !== 0 && code !== 1 && code !== 3) {
		return { ...result, error: `Callamity failed with exit code ${code}:\n${stderr}` };
	}
	await writeFile(`${file}.json`, stdout);

	const report = JSON.parse(stdout) as Report;
	if (report.verdict === 'inconclusive') return { ...result, error: `can't be compared: ${report.notes.join(' ')}` };
	if (report.findings.length === 0) {
		for (const extension of ['html', 'md', 'json']) await rm(`${file}.${extension}`, { force: true });
	} else if (existsSync(`${file}.md`)) {
		result.issues = await readFile(`${file}.md`, 'utf8');
	}
	for (const { kind, in: place, path: stack, a, b } of report.findings) {
		const fn = a ?? b;
		if (!fn) {
			const difference = `${kind} (${stack[0]?.cause ?? 'callback'})`;
			result.found.push(difference);
			result.locations.set(difference, place.label ?? 'unknown');
			continue;
		}
		const { original, url, line } = fn.location;
		// The names are from before the build, for example `missing Cart#render`: a call that only the native page makes.
		const difference = `${kind} ${original?.name ?? fn.name}`;
		const source = original?.source.replace(/^(\.\.\/)+/, '').replace(/\?.*/, '');
		result.found.push(difference);
		result.locations.set(difference, original ? `${source}:${original.line}` : `${new URL(url).pathname}:${line}`);
	}
	return { ...result, ...findChanges(known[mode][scenario], result.found) };
}

function callamity(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
	const child = spawn(path.join(PLAYGROUND, 'node_modules/.bin/callamity'), args, { cwd: PLAYGROUND });
	let stdout = '';
	let stderr = '';
	child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data));
	child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data));
	return new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('close', (code) => resolve({ code, stdout, stderr }));
	});
}

function describeResult({ scenario, mode, error, found, added, fixed, locations }: Result): string {
	const name = `${scenario} (${mode})`;
	if (error) return `✘ ${name}: ${error}`;
	if (!added.length && !fixed.length) {
		return found.length ? `✔ ${name}: known differences` : `✔ ${name}`;
	}
	return [
		`✘ ${name}`,
		...added.map((difference) => `    new difference: ${difference}, ${locations.get(difference)}`),
		...fixed.map((difference) => `    fixed: ${difference}`),
	].join('\n');
}

/** Rewrites the known differences of the scenarios that were compared. */
function update(results: Result[]) {
	for (const mode of selectedModes) {
		for (const { scenario, found } of results.filter((result) => result.mode === mode && !result.error)) {
			const differences = updateDifferences(known[mode][scenario], found);
			if (differences) known[mode][scenario] = differences;
			else delete known[mode][scenario];
		}
		writeKnownDifferences(mode, known[mode]);
	}
}

/** Says what changed and what to do about it, in Markdown: for the terminal, the log and the summary of the CI job. */
function summarize(results: Result[]): string {
	const errors = results.filter(({ error }) => error);
	const added = results.filter((result) => result.added.length);
	const fixed = results.filter((result) => result.fixed.length);
	const changed = results.filter(
		(result) => errors.includes(result) || added.includes(result) || fixed.includes(result),
	);
	const passed = `${results.length - changed.length} of ${results.length} comparisons are as expected.`;
	if (!changed.length) return passed;

	const { GITHUB_RUN_ID: runId, GITHUB_REPOSITORY: repository } = process.env;
	const list = ['```', ...changed.map(describeResult), '```'].join('\n');
	if (options.update) {
		const isNew = added.length > 0 && 'The new differences have the cause `uninvestigated`. Fix them if you can.';
		return [passed, list, 'The known differences are updated.', isNew].filter(Boolean).join('\n\n');
	}

	const commands = changed.map(
		({ scenario, mode }) => `PIERCING=${mode === 'pierced'} pnpm compare-executions ${scenario}`,
	);
	const reports = runId
		? `Download them with \`gh run download ${runId} --repo ${repository} --pattern 'execution-comparison-*'\`.`
		: `They're in ${path.relative(process.cwd(), REPORTS)}/.`;
	return [
		passed,
		list,
		added.length > 0 &&
			"**New differences:** a fragment does something else than the same page without Web Fragments. Fix that in your change. If it can't be fixed, a maintainer has to agree before you add it to the known differences.",
		fixed.length > 0 &&
			'**Fixed:** a known difference is gone. Nice! It has to leave the known differences: run the command below with `--update`, and commit the changes.',
		errors.some(({ error }) => error?.startsWith("can't be compared")) &&
			"**Can't be compared:** if the fragment has no scripts, add the scenario to `_callamity_/known-differences/skipped.jsonc` with that reason.",
		`To compare again, run this in \`packages/web-fragments/test/playground\`:\n\n\`\`\`sh\n${commands.join('\n')}\n\`\`\``,
		(added.length > 0 || errors.length > 0) &&
			`Each comparison has three reports. The \`.html\` file steps through both executions around the place where they start to diverge. The \`.md\` file is a bug report with the source code and the call stack, and the \`.json\` file has all details for tools and agents. ${reports}`,
		// demoted, so that they are below the heading of the scenario
		...added.map(
			({ scenario, mode, issues }) =>
				`#### ${scenario} (${mode})\n\n${issues.slice(0, 20_000).replace(/^(#+ )/gm, '####$1')}`,
		),
	]
		.filter(Boolean)
		.join('\n\n');
}
