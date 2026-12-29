/**
 * Checks that the scripts of the fragments in the playground run as they do without Web Fragments.
 *
 * Callamity records the function calls of each `fragment.html` twice: as a page of its own, and as a fragment in a
 * minimal app shell. Any difference that isn't in `known-differences.ts` fails, and so does an entry there that's no
 * longer needed.
 *
 *     PIERCING=true pnpm compare-executions [scenario...]
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { KNOWN_DIFFERENCES, NOT_COMPARABLE } from './known-differences.ts';

/** The parts of Callamity's JSON report that we use. */
interface FunctionRef {
	name: string;
	location: { original?: { name?: string } };
}
interface Report {
	verdict: 'equivalent' | 'diverged' | 'inconclusive';
	notes: string[];
	findings: { kind: string; a?: FunctionRef; b?: FunctionRef }[];
}

const PLAYGROUND = path.resolve(import.meta.dirname, '..');
const PIERCING = process.env.PIERCING !== 'false';
const REPORTS = path.join(PLAYGROUND, `node_modules/.wf-playground-tests/execution-comparison-piercing-${PIERCING}`);

/** The scripts that only the app shell has. The preset hides the rest of Web Fragments. */
const SHELL_SCRIPTS = [
	'/assets/execution-comparison_index.html',
	'/assets/modulepreload-polyfill',
	'/assets/is-bound-fragment',
	'/assets/elements-',
];

/**
 * Scenarios with a `setInterval()`. A recording ends when the page is quiet, or after ten seconds, so these take much
 * longer than the others. They start first, so that nothing has to wait for them at the end.
 */
const NEVER_QUIET = ['fragment-destruction', 'location-and-history'];

/** Each comparison has one browser at a time. More of them don't help once they wait for the CPU. */
const CONCURRENCY = process.env.CI ? 2 : Math.max(1, Math.floor(availableParallelism() / 3));

const servers: ChildProcess[] = [];
const recordings = await mkdtemp(path.join(tmpdir(), 'execution-comparison-'));
try {
	process.exitCode = (await compareAll(await findScenarios(process.argv.slice(2)))) ? 0 : 1;
} finally {
	for (const server of servers) server.kill();
	await rm(recordings, { recursive: true, force: true });
}

async function findScenarios(requested: string[]): Promise<string[]> {
	const all = (await readdir(PLAYGROUND)).filter((name) => existsSync(path.join(PLAYGROUND, name, 'fragment.html')));
	const unknown = [...requested, ...Object.keys(KNOWN_DIFFERENCES), ...Object.keys(NOT_COMPARABLE)].filter(
		(name) => !all.includes(name),
	);
	if (unknown.length > 0) throw new Error(`There is no fragment.html for: ${unknown.join(', ')}`);
	return (requested.length > 0 ? requested : all).filter((name) => {
		if (name in NOT_COMPARABLE) console.log(`- ${name}: skipped, ${NOT_COMPARABLE[name]}`);
		return !(name in NOT_COMPARABLE);
	});
}

async function compareAll(scenarios: string[]): Promise<boolean> {
	await rm(REPORTS, { recursive: true, force: true });
	await mkdir(REPORTS, { recursive: true });
	const native = await startServer('native');
	const fragment = await startServer('minimal-shell');

	const isSlow = (scenario: string) => Number(NEVER_QUIET.includes(scenario));
	const queue = scenarios.toSorted((a, b) => isSlow(b) - isSlow(a));
	const failed: string[] = [];
	const work = async () => {
		for (let scenario = queue.shift(); scenario; scenario = queue.shift()) {
			const problem = await compare(scenario, native, fragment);
			if (problem) failed.push(scenario);
			console.log(problem ? `✘ ${scenario}: ${problem}` : `✔ ${scenario}${known(scenario).length ? ' (known)' : ''}`);
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, work));

	console.log(`\n${scenarios.length - failed.length} of ${scenarios.length} scenarios passed (piercing: ${PIERCING}).`);
	if (failed.length > 0) console.log(`Failed: ${failed.sort().join(', ')}\nReports: ${REPORTS}`);
	return failed.length === 0;
}

/** Starts the playground's server in one of the modes that only `vite.config.ts` knows, and returns its URL. */
async function startServer(mode: 'native' | 'minimal-shell'): Promise<string> {
	// Vite refuses to serve the same build twice by default.
	const args = ['preview', '--mode', mode, '--port', '0', '--bypass-lock'];
	const server = spawn(path.join(PLAYGROUND, 'node_modules/.bin/vite'), args, {
		cwd: PLAYGROUND,
		env: { ...process.env, PIERCING: String(PIERCING), NO_COLOR: '1' },
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	servers.push(server);
	return new Promise((resolve, reject) => {
		let output = '';
		server.stdout.on('data', (data) => {
			output += data;
			const url = /Local:\s+(http:\/\/localhost:\d+)\//.exec(output)?.[1];
			if (url) resolve(url);
		});
		server.on('error', reject);
		server.on('exit', (code) => reject(new Error(`The server for "${mode}" exited with code ${code}:\n${output}`)));
	});
}

function known(scenario: string) {
	return (KNOWN_DIFFERENCES[scenario] ?? []).filter(({ piercing = PIERCING }) => piercing === PIERCING);
}

/** Returns what's wrong, if anything. */
async function compare(scenario: string, native: string, fragment: string): Promise<string | undefined> {
	// Everything else in this scenario belongs to its app shell.
	const pathname = scenario === 'fragment-redirects' ? '/fragment-redirects/app/redirected' : `/${scenario}/`;
	const file = path.join(REPORTS, scenario);
	const { code, stdout, stderr } = await callamity([
		'compare',
		native + pathname,
		fragment + pathname,
		...['--label-a', 'native', '--label-b', 'web fragment (wf)', '--title', scenario],
		...['--preset', 'web-fragments', ...SHELL_SCRIPTS.flatMap((script) => ['--transparent', script])],
		...['--explain', '--json', '--html', `${file}.html`, '--out', path.join(recordings, scenario)],
	]);
	// 0, 1 and 3 are the verdicts.
	if (code !== 0 && code !== 1 && code !== 3) return `Callamity failed with exit code ${code}:\n${stderr}`;

	const report = JSON.parse(stdout) as Report;
	if (report.verdict === 'inconclusive') return `can't be compared: ${report.notes.join(' ')}`;

	const found = report.findings.map(describe);
	const expected = known(scenario).flatMap(({ findings }) => findings);
	const unexpected = without(found, expected);
	const missing = without(expected, found);
	if (unexpected.length === 0 && missing.length === 0) {
		await rm(`${file}.html`, { force: true });
		return undefined;
	}
	await writeFile(`${file}.json`, stdout);
	return [
		...unexpected.map((finding) => `\n    new difference: ${finding}`),
		...missing.map((finding) => `\n    no longer differs, so remove it from known-differences.ts: ${finding}`),
	].join('');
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

/** For example `missing Cart#render`: a call that only the native page makes. The names are from before the build. */
function describe({ kind, a, b }: Report['findings'][number]): string {
	const fn = a ?? b;
	return `${kind} ${fn?.location.original?.name ?? fn?.name}`;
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
