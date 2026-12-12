/**
 * Runs a server command with a port appended to it:
 *
 *   node scripts/with-port.ts <default port> <endpoint variable> <command> [...args]
 *
 * The port is PORT if it's set, as launchers do. Otherwise it's the default port, or a free one if that's taken.
 * The endpoint variable is the one that tells the sample hosts where the server runs.
 */
import { spawn } from 'node:child_process';
import { announce, pickPort } from './ports.ts';

const [defaultPortArg, endpointVariable, command, ...args] = process.argv.slice(2);
const defaultPort = Number(defaultPortArg);
const port = process.env.PORT ? Number(process.env.PORT) : await pickPort(defaultPort);

if (!process.env.PORT) {
	announce(process.env.npm_package_name ?? command, port, defaultPort);
	if (port !== defaultPort) {
		console.log(`[ports] To use it in a host, start the host with ${endpointVariable}=http://localhost:${port}`);
	}
}

const child = spawn(command, [...args, String(port)], { stdio: 'inherit', shell: process.platform === 'win32' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
	process.on(signal, () => child.kill(signal));
}
child.on('error', (error) => {
	console.error(error);
	process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 1));
