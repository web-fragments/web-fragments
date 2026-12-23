import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The CPU time and memory of a browser's processes, for the browsers that don't tell how much a page uses.

type Process = { pid: number; parent: number; command: string };

function listProcesses(): Process[] {
	return execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf-8', maxBuffer: 1e8 })
		.split('\n')
		.map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/))
		.filter((match) => match !== null)
		.map(([, pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command }));
}

/**
 * Launches a browser, and returns a function that lists its processes. On macOS, WebKit's processes aren't children of
 * the browser, so they're found by their path, among the processes that started since.
 */
export async function trackProcesses<T>(launch: () => Promise<T>, browserPath: string) {
	const before = new Set(listProcesses().map(({ pid }) => pid));
	const launched = await launch();
	const root = browserPath.match(/^.*\/ms-playwright\/[^/]+/)?.[0] ?? browserPath;
	return {
		launched,
		pids: () =>
			listProcesses()
				.filter(({ pid, command }) => !before.has(pid) && command.includes(root))
				.map(({ pid }) => pid),
	};
}

/** The CPU time that the processes have used so far, in milliseconds. It advances in steps of 10ms. */
export function cpuTimeOf(pids: number[]) {
	if (process.platform === 'linux') {
		return pids.reduce((total, pid) => {
			// the fields after the command, which is in parentheses: utime and stime are the 12th and 13th
			const fields = readFileSync(`/proc/${pid}/stat`, 'utf-8')
				.replace(/^.*\) /s, '')
				.split(' ');
			return total + (Number(fields[11]) + Number(fields[12])) * 10;
		}, 0);
	}
	const output = execFileSync('ps', ['-o', 'time=', '-p', pids.join()], { encoding: 'utf-8' });
	return output
		.trim()
		.split('\n')
		.reduce((total, time) => total + time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000, 0);
}

/** The memory that only these processes use, in bytes. */
export function memoryOf(pids: number[]) {
	if (process.platform === 'linux') {
		return pids.reduce((total, pid) => {
			const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf-8');
			const privateKb = [...rollup.matchAll(/^Private_(?:Clean|Dirty):\s+(\d+) kB$/gm)];
			return total + privateKb.reduce((sum, [, kb]) => sum + Number(kb) * 1024, 0);
		}, 0);
	}
	if (process.platform === 'darwin') {
		const output = execFileSync('footprint', ['--format', 'bytes', ...pids.map(String)], { encoding: 'utf-8' });
		return [...output.matchAll(/^(?!Summary).*Footprint: (\d+) B/gm)].reduce(
			(total, [, bytes]) => total + Number(bytes),
			0,
		);
	}
	throw new Error(`Measuring process memory isn't supported on ${process.platform}`);
}
