import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { announce, pickPort } from '../../../scripts/ports.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const nodeServersRoot = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(nodeServersRoot, '..', '..');

const PNPM_COMMAND = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

// The fragments of the pierced-react sample, which the servers' gateways route to, their default ports,
// and the variables that tell the gateways where they run
const fragments = [
	{
		id: 'react-router',
		filter: 'pierced-react___react-router-fragment',
		port: 3000,
		endpointVariable: 'REACT_ROUTER_ENDPOINT',
	},
	{ id: 'qwik-v1', filter: 'pierced-react___qwik-v1-fragment', port: 8123, endpointVariable: 'QWIK_V1_ENDPOINT' },
];

const serverTarget = process.argv[2] ?? 'express';
const serverEntries = {
	express: { entry: 'app/server/src/express.ts', port: 3005 },
	connect: { entry: 'app/server/src/connect.ts', port: 3006 },
};

if (!Object.prototype.hasOwnProperty.call(serverEntries, serverTarget)) {
	console.error(`Unknown server target "${serverTarget}". Expected one of: ${Object.keys(serverEntries).join(', ')}`);
	process.exit(1);
}

const childProcesses = [];
let shuttingDown = false;

function spawnProcess(name, command, args, options) {
	const child = spawn(command, args, {
		stdio: 'inherit',
		env: process.env,
		...options,
	});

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
			if (!child.killed) {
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
for (const fragment of fragments) {
	// The fragment already runs if its endpoint is set
	if (process.env[fragment.endpointVariable]) continue;

	const port = await pickPort(fragment.port);
	announce(fragment.filter, port, fragment.port);
	endpoints[fragment.endpointVariable] = `http://localhost:${port}`;
	spawnProcess(`fragment:${fragment.id}`, PNPM_COMMAND, ['--filter', fragment.filter, 'buildAndServe'], {
		cwd: workspaceRoot,
		env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
	});
}

const { entry: serverEntry, port: defaultServerPort } = serverEntries[serverTarget];
const serverPort = process.env.PORT ? Number(process.env.PORT) : await pickPort(defaultServerPort);
if (!process.env.PORT) {
	announce(`node-servers ${serverTarget}`, serverPort, defaultServerPort);
}
console.log(`Launching ${serverTarget} server...`);
const serverProcess = spawnProcess(`server:${serverTarget}`, PNPM_COMMAND, ['exec', 'tsx', serverEntry], {
	cwd: nodeServersRoot,
	env: { ...process.env, ...endpoints, PORT: String(serverPort) },
});

serverProcess.on('exit', (code, signal) => {
	if (!shuttingDown) {
		const reason = signal ? `signal ${signal}` : `code ${code}`;
		console.log(`\nserver ${serverTarget} exited (${reason}). Stopping fragments...`);
	}
	shutdown(typeof code === 'number' ? code : 0);
});
