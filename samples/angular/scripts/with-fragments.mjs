// Builds and serves the fragments, then runs the host's command given in the arguments, for example:
//
//   node scripts/with-fragments.mjs ng serve
//
// Each fragment listens on port 0, so the operating system gives it a free port, and prints its URL. The host's gateway
// gets the URLs in the environment variables below. A fragment whose variable is already set runs elsewhere, so it isn't
// started (as in the samples' tests).
import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

const fragments = [
	{ filter: 'angular___angular-v21-fragment', endpointVariable: 'ANGULAR_V21_ENDPOINT' },
	{ filter: 'angular___angular-v20-fragment', endpointVariable: 'ANGULAR_V20_ENDPOINT' },
];

const children = [];
let stopping = false;

function run(command, args, options) {
	const child = spawn(command, args, { shell: process.platform === 'win32', ...options });
	children.push(child);
	child.on('error', (error) => {
		console.error(error);
		stop(1);
	});
	// When one process exits, stop the others
	child.on('exit', (code) => stop(code ?? 1));
	return child;
}

function stop(exitCode) {
	if (stopping) return;
	stopping = true;
	process.exitCode = exitCode;
	const running = () => children.filter((child) => child.exitCode === null && child.signalCode === null);
	running().forEach((child) => child.kill('SIGTERM'));
	setTimeout(() => {
		running().forEach((child) => child.kill('SIGKILL'));
		process.exit();
	}, 5_000).unref();
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

function startFragment({ filter, endpointVariable }) {
	const child = run('pnpm', ['--filter', filter, 'buildAndServe'], { stdio: ['ignore', 'pipe', 'inherit'] });
	return new Promise((resolve) => {
		let output = '';
		child.stdout.on('data', (chunk) => {
			process.stdout.write(chunk);
			output += stripVTControlCharacters(chunk.toString());
			const ready = output.match(/running at (http:\/\/127\.0\.0\.1:\d+)\n/);
			if (ready) resolve([endpointVariable, ready[1]]);
		});
	});
}

const endpoints = await Promise.all(
	fragments.filter(({ endpointVariable }) => !process.env[endpointVariable]).map(startFragment),
);

const [command, ...args] = process.argv.slice(2);
run(command, args, { stdio: 'inherit', env: { ...process.env, ...Object.fromEntries(endpoints) } });
