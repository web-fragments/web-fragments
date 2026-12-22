import type { App } from './apps.ts';
import type { BrowserName, Sample } from './measure.ts';
import type { Variant } from './server.ts';

export type BrowserResults = {
	version: string;
	/** By app id and variant */
	samples: Record<string, Partial<Record<Variant, Sample[]>>>;
};

export type Results = {
	date: string;
	machine: string;
	node: string;
	iterations: number;
	/** The commit or ref that `baseline` was built from */
	baseline?: string;
	browsers: Partial<Record<BrowserName, BrowserResults>>;
};

type Metric = {
	key: string;
	title: string;
	unit: string;
	value(sample: Sample): number | undefined;
	/** An increase over the baseline counts as a regression if it exceeds this amount and this share of the value */
	threshold: { amount: number; share: number };
	/** Whether a regression fails the benchmark, or only warns */
	onRegression: 'fail' | 'warn';
};

const metrics: Metric[] = [
	{
		key: 'memory',
		title: 'Memory',
		unit: 'MB',
		value: (sample) => sample.memory / 1e6,
		threshold: { amount: 0.1, share: 0 },
		// memory after garbage collection barely varies between runs, so an increase is real
		onRegression: 'fail',
	},
	{
		key: 'loadCpu',
		title: 'CPU time to load',
		unit: 'ms',
		value: (sample) => sample.loadCpu,
		threshold: { amount: 3, share: 0.05 },
		onRegression: 'warn',
	},
	{
		key: 'loadTime',
		title: 'Time until interactive',
		unit: 'ms',
		value: (sample) => sample.loadTime,
		threshold: { amount: 5, share: 0.1 },
		onRegression: 'warn',
	},
	{
		key: 'operations',
		title: 'Time of the operations',
		unit: 'ms',
		value: (sample) => sample.operations && Object.values(sample.operations).reduce((sum, time) => sum + time, 0),
		threshold: { amount: 3, share: 0.05 },
		onRegression: 'warn',
	},
];

/** The value below which the given share of the values are. */
export function quantile(values: number[], share: number) {
	const sorted = values.toSorted((a, b) => a - b);
	const position = (sorted.length - 1) * share;
	const below = sorted[Math.floor(position)];
	return below + (sorted[Math.ceil(position)] - below) * (position % 1);
}

const median = (values: number[]) => quantile(values, 0.5);

export type Regression = { title: string; onRegression: 'fail' | 'warn' };

/** Compares two versions, and returns whether the second one costs more than the metric's threshold allows. */
export function isRegression(baseline: number[], current: number[], { amount, share }: Metric['threshold']) {
	const increase = median(current) - median(baseline);
	return (
		increase > Math.max(amount, share * median(baseline)) &&
		// noise makes the two ranges overlap
		quantile(current, 0.25) > quantile(baseline, 0.75)
	);
}

const format = (value: number, unit: string) => `${value.toFixed(unit === 'MB' ? 2 : 1)} ${unit}`;
const signed = (value: number, unit: string) => (value < 0 ? '−' : '+') + format(Math.abs(value), unit);
const percent = (value: number) => `${value < 0 ? '−' : '+'}${Math.abs(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`;

/** Renders the results as Markdown, and lists the regressions. */
export function createReport(apps: App[], results: Results) {
	const regressions: Regression[] = [];
	const lines: string[] = [];

	for (const { version, samples } of Object.values(results.browsers)) {
		lines.push(`### ${version}`, '');
		lines.push(`| | App | Standalone | As a fragment | Overhead |${results.baseline ? ' Change |' : ''}`);
		lines.push(`| --- | --- | ---: | ---: | ---: |${results.baseline ? ' ---: |' : ''}`);
		for (const metric of metrics) {
			let title = metric.title;
			for (const app of apps) {
				const values = (variant: Variant) =>
					(samples[app.id]?.[variant] ?? []).map(metric.value).filter((value) => value !== undefined);
				const [standalone, current, baseline] = [values('standalone'), values('current'), values('baseline')];
				if (!standalone.length) continue;

				const overhead = median(current) - median(standalone);
				const cells = [
					title && `**${title}**`,
					app.title,
					format(median(standalone), metric.unit),
					format(median(current), metric.unit),
					`${signed(overhead, metric.unit)} (${percent(overhead / median(standalone))})`,
				];
				if (results.baseline) {
					const regressed = isRegression(baseline, current, metric.threshold);
					if (regressed) {
						regressions.push({
							title: `${version}, ${app.title}: ${metric.title.toLowerCase()} went from ${format(median(baseline), metric.unit)} to ${format(median(current), metric.unit)}`,
							onRegression: metric.onRegression,
						});
					}
					const icon = regressed ? (metric.onRegression === 'fail' ? '❌ ' : '⚠️ ') : '';
					cells.push(icon + signed(median(current) - median(baseline), metric.unit));
				}
				lines.push(`| ${cells.join(' | ')} |`);
				title = '';
			}
		}
		lines.push('');
	}

	lines.push(
		`Medians of ${results.iterations} runs on ${results.machine}, Node.js ${results.node}.` +
			(results.baseline ? ` "Change" compares with web-fragments at \`${results.baseline}\`.` : ''),
	);
	return { markdown: lines.join('\n') + '\n', regressions };
}
