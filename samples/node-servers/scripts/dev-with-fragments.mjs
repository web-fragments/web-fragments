import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { endpointVariables, startFragment } from '../../pierced-react/fragments/start.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const nodeServersRoot = path.resolve(__dirname, '..');

const PNPM_COMMAND = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

// The fragments of the pierced-react sample, which the servers' gateways route to
const fragments = ['react-router', 'qwik-v1'];

const serverTarget = process.argv[2] ?? 'express';
const serverEntries = {
	express: 'app/server/src/express.ts',
	connect: 'app/server/src/connect.ts',
};

if (!Object.prototype.hasOwnProperty.call(serverEntries, serverTarget)) {
	console.error(`Unknown server target "${serverTarget}". Expected one of: ${Object.keys(serverEntries).join(', ')}`);
	process.exit(1);
}

const childProcesses = [];
let shuttingDown = false;

function spawnProcess(name, command, args, options) {
	return watchProcess(name, spawn(command, args, { stdio: 'inherit', ...options }));
}

function watchProcess(name, child) {
	childProcesses.push({ name, child });

	child.on('exit', (code, signal) => {
		if (shuttingDown) {
			return;
		}
		const reason = signal ? `signal ${signal}` : `code ${code}`;
		console.error(`\n[${name}] exited unexpectedly (${reason}). Shutting down remaining processes...`);
		shutdown(typeof code === 'number' ? code : 1);
	});

	child.on('error', (error) => {
		if (shuttingDown) {
			return;
		}
		console.error(`\n[${name}] failed to start:`, error);
		shutdown(1);
	});

	return child;
}

function shutdown(exitCode = 0) {
	if (shuttingDown) {
		return;
	}
	shuttingDown = true;

	for (const { child } of childProcesses) {
		if (!child.killed) {
			child.kill('SIGINT');
		}
	}

	setTimeout(() => {
		for (const { child } of childProcesses) {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
			}
		}
		process.exit(exitCode);
	}, 5_000).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

if (process.stdin) {
	process.stdin.resume();
}

console.log('Starting fragments in parallel...');
const endpoints = {};
await Promise.all(
	fragments.map(async (name) => {
		// The fragment already runs elsewhere if its endpoint variable is set
		if (process.env[endpointVariables[name]]) return;

		const { child, url } = startFragment(name);
		watchProcess(`fragment:${name}`, child);
		endpoints[endpointVariables[name]] = await url;
	}),
);

const serverEntry = serverEntries[serverTarget];
console.log(`Launching ${serverTarget} server...`);
const serverProcess = spawnProcess(`server:${serverTarget}`, PNPM_COMMAND, ['exec', 'tsx', serverEntry], {
	cwd: nodeServersRoot,
	env: { ...process.env, ...endpoints },
});

serverProcess.on('exit', (code, signal) => {
	if (!shuttingDown) {
		const reason = signal ? `signal ${signal}` : `code ${code}`;
		console.log(`\nserver ${serverTarget} exited (${reason}). Stopping fragments...`);
	}
	shutdown(typeof code === 'number' ? code : 0);
});
