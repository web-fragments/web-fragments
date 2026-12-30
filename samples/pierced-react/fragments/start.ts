import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

/**
 * The fragments of this sample, and the environment variables that tell a host's gateway where they run.
 */
export const endpointVariables = {
	'react-router': 'REACT_ROUTER_ENDPOINT',
	'qwik-v1': 'QWIK_V1_ENDPOINT',
	'qwik-v2': 'QWIK_V2_ENDPOINT',
};

/**
 * Builds and serves a fragment.
 *
 * The fragments' servers listen on port 0, so the operating system gives each of them a free port. Two servers can
 * never get the same port, however many samples run at once, but the port is only known once the server has started.
 * `url` resolves with the URL that the server prints then. Pass it to the host in the fragment's endpoint variable.
 */
export function startFragment(name: keyof typeof endpointVariables) {
	const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
	const child = spawn(pnpm, ['--filter', `pierced-react___${name}-fragment`, 'buildAndServe'], {
		stdio: ['ignore', 'pipe', 'inherit'],
		env: { ...process.env, NODE_ENV: 'production' },
	});

	const url = new Promise<string>((resolve, reject) => {
		let output = '';
		child.stdout.on('data', (chunk: Buffer) => {
			process.stdout.write(chunk);
			output += stripVTControlCharacters(chunk.toString());
			// Vite prints "Local: <url>", and wrangler "Ready on <url>"
			const ready = output.match(/(?:Local:|Ready on)\s+(http:\/\/127\.0\.0\.1:\d+)\s*[/\n]/);
			if (ready) resolve(ready[1]);
		});
		child.on('error', reject);
		child.on('exit', () => reject(new Error(`The ${name} fragment exited before it was ready`)));
	});

	return { child, url };
}
