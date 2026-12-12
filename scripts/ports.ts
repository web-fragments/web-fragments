import { once } from 'node:events';
import { connect, createServer } from 'node:net';

/**
 * Port selection for the repo's dev and test servers, so that several checkouts can run theirs at the same time.
 *
 * Whoever starts a server picks its port here first, and passes it down: to the server, which must fail if it can't
 * bind exactly that port, and to everything that talks to the server.
 */

const picked = new Set<number>();

/**
 * Returns defaultPort if it's free, or a free ephemeral port if it isn't.
 */
export async function pickPort(defaultPort: number): Promise<number> {
	let port = defaultPort;
	if (picked.has(port) || !(await isFree(port)) || !(await claim(port))) {
		do {
			port = await ephemeralPort();
		} while (picked.has(port) || !(await isFree(port)));
	}
	picked.add(port);
	return port;
}

/**
 * Picks a port for each named server, for a Playwright config.
 *
 * Playwright loads the config in the main process and again in every worker. The main process picks the ports, and the
 * workers read them from an environment variable that they inherit.
 */
export async function pickTestPorts<Name extends string>(
	defaultPorts: Record<Name, number>,
): Promise<Record<Name, number>> {
	if (!process.env.WF_TEST_PORTS) {
		const ports: Record<string, number> = {};
		for (const [name, defaultPort] of Object.entries<number>(defaultPorts)) {
			ports[name] = await pickPort(defaultPort);
			announce(name, ports[name], defaultPort);
		}
		process.env.WF_TEST_PORTS = JSON.stringify(ports);
	}
	return JSON.parse(process.env.WF_TEST_PORTS);
}

export function announce(name: string, port: number, defaultPort: number) {
	const reason = port === defaultPort ? '' : ` (port ${defaultPort} is taken)`;
	console.log(`[ports] ${name}: http://localhost:${port}${reason}`);
}

/**
 * A server may listen on only one of the loopback addresses, and macOS lets another one bind the same port on the other
 * address or on all of them. So look for a server on both addresses before trying to bind the port.
 */
async function isFree(port: number) {
	if ((await accepts(port, '127.0.0.1')) || (await accepts(port, '::1'))) return false;
	const server = await listen(port);
	server?.close();
	return server !== undefined;
}

function accepts(port: number, host: string) {
	return new Promise<boolean>((resolve) => {
		const socket = connect({ port, host });
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('error', () => resolve(false));
	});
}

/**
 * A server can take a minute to bind the port picked for it, for example because it's built first. Until then the port
 * still looks free to other launchers. To claim it, the launcher listens on a companion port for as long as it runs.
 */
async function claim(port: number) {
	const server = await listen(port + 20_000, '127.0.0.1');
	server?.unref();
	return server !== undefined;
}

async function ephemeralPort() {
	const server = await listen(0);
	if (!server) throw new Error('No free port found');
	const { port } = server.address() as { port: number };
	await new Promise((resolve) => server.close(resolve));
	return port;
}

async function listen(port: number, host?: string) {
	const server = createServer().listen({ port, host });
	try {
		await once(server, 'listening');
		return server;
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === 'EADDRINUSE' || code === 'EACCES') return undefined;
		throw error;
	}
}
