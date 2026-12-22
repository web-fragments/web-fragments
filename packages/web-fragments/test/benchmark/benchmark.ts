import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { apps as allApps } from './apps.ts';
import { launch, type BrowserName } from './measure.ts';
import { createReport, type BrowserResults, type Results } from './report.ts';
import { outDir, startServers, type Variant } from './server.ts';

const { values: options } = parseArgs({
	options: {
		browser: { type: 'string', multiple: true, default: ['chromium'] },
		app: { type: 'string', multiple: true, default: allApps.map((app) => app.id) },
		iterations: { type: 'string', default: '20' },
		baseline: { type: 'string' },
	},
});
const iterations = Number(options.iterations);
const apps = allApps.filter((app) => options.app.includes(app.id));
const packageDir = path.resolve(import.meta.dirname, '../..');

/** Copies the package's source at a commit to a directory from which it finds the installed dependencies. */
function checkOutSource(ref: string) {
	const directory = path.join(outDir, 'baseline');
	rmSync(directory, { recursive: true, force: true });
	mkdirSync(directory, { recursive: true });
	const archive = execFileSync('git', ['archive', ref, 'src'], { cwd: packageDir, maxBuffer: 1e9 });
	execFileSync('tar', ['-x', '-C', directory], { input: archive });
	return path.join(directory, 'src');
}

const sources: Partial<Record<Variant, string>> = { current: path.join(packageDir, 'src') };
if (options.baseline) sources.baseline = checkOutSource(options.baseline);

const servers = await startServers(apps, sources);
const variants = Object.keys(servers.urls) as Variant[];
const results: Results = {
	date: new Date().toISOString(),
	machine: `${os.cpus()[0].model.trim()} (${os.platform()})`,
	node: process.versions.node,
	iterations,
	baseline: options.baseline,
	browsers: {},
};

for (const browserName of options.browser as BrowserName[]) {
	const { version, measure, close } = await launch(browserName);
	const samples: BrowserResults['samples'] = {};
	results.browsers[browserName] = { version, samples };

	// The first iteration fills the servers' caches and isn't counted
	for (let iteration = 0; iteration <= iterations; iteration++) {
		console.error(`${version}: ${iteration ? `run ${iteration} of ${iterations}` : 'warm-up'}`);
		for (const app of apps) {
			// The variants take turns, and swap places in each iteration, so that a slow moment of the machine affects all
			for (let i = 0; i < variants.length; i++) {
				const variant = variants[(i + iteration) % variants.length];
				const sample = await measure(app, servers.urls[variant] + app.path);
				if (iteration) ((samples[app.id] ??= {})[variant] ??= []).push(sample);
			}
		}
	}
	await close();
}
servers.stop();

const { markdown, regressions } = createReport(apps, results);
writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, '\t'));
writeFileSync(path.join(outDir, 'report.md'), markdown);
console.log(markdown);

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
for (const { title, onRegression } of regressions) {
	const level = onRegression === 'fail' ? 'error' : 'warning';
	console.log(process.env.GITHUB_ACTIONS ? `::${level} title=Benchmark::${title}` : `${level}: ${title}`);
}
process.exit(regressions.some(({ onRegression }) => onRegression === 'fail') ? 1 : 0);
