// Spike: starts sample servers from their Bazel-built outputs: the fragments first, then the hosts.
//
//   serve.mjs <server>[:<port>][@source] ...     e.g. serve.mjs react-router qwik-v1 qwik-v2 express:3005
//
// A server marked @source runs from the source tree instead (only under `bazel run`), so that its dev server
// sees edits and hot-reloads them. It uses the node_modules that `pnpm install` created there.
//
// Bazel's outputs are read-only, and workerd, wrangler and vite write state next to the app, so every server runs from
// a writable copy of its app in a temporary directory, with node_modules linked back to the Bazel-built one.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'wf-samples-'));

const vite = 'node_modules/vite/bin/vite.js';
const wrangler = 'node_modules/wrangler/bin/wrangler.js';
const tsx = 'node_modules/tsx/dist/cli.mjs';
const fragments = 'samples/pierced-react/fragments';

const servers = {
	// fragments, on the ports the hosts' gateways route to
	'react-router': { dir: `${fragments}/react-router`, port: 3000, args: (p) => [vite, 'preview', '--port', p, '--strictPort'] },
	'qwik-v1': { dir: `${fragments}/qwik-v1`, port: 8123, args: (p) => [wrangler, 'dev', '--port', p, '--inspector-port', '9232'] },
	'qwik-v2': { dir: `${fragments}/qwik-v2`, port: 8124, args: (p) => [wrangler, 'dev', '--port', p, '--inspector-port', '9233'] },
	// hosts
	express: { dir: 'samples/node-servers', port: 3005, args: () => [tsx, 'app/server/src/express.ts'] },
	connect: { dir: 'samples/node-servers', port: 3006, args: () => [tsx, 'app/server/src/connect.ts'] },
	'pierced-react-preview': { dir: 'samples/pierced-react', port: 4173, args: (p) => [vite, 'preview', '--port', p, '--strictPort'] },
	'pierced-react-dev': { dir: 'samples/pierced-react', port: 5173, args: (p) => [vite, 'dev', '--port', p, '--strictPort'] },
};

const children = [];
let stopping = false;
function stop(code) {
	if (stopping) return;
	stopping = true;
	for (const child of children) child.kill('SIGTERM');
	setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

function writableCopy(name, dir) {
	const from = path.join(root, dir);
	const to = path.join(tmp, name);
	fs.cpSync(from, to, {
		recursive: true,
		dereference: true,
		filter: (source) => path.basename(source) !== 'node_modules',
	});
	for (const entry of fs.readdirSync(to, { recursive: true, withFileTypes: true })) {
		fs.chmodSync(path.join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644);
	}
	fs.symlinkSync(path.join(from, 'node_modules'), path.join(to, 'node_modules'));
	return to;
}

async function listening(port) {
	for (let attempt = 0; attempt < 300; attempt++) {
		try {
			await fetch(`http://localhost:${port}/`);
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
	throw new Error(`Nothing is listening on port ${port} after 60 seconds`);
}

async function start(spec) {
	const fromSource = spec.endsWith('@source');
	const [name, portOverride] = spec.replace('@source', '').split(':');
	const server = servers[name];
	if (!server) throw new Error(`Unknown server "${name}". Known servers: ${Object.keys(servers).join(', ')}`);
	const port = String(portOverride ?? server.port);
	const child = spawn(process.execPath, server.args(port), {
		cwd: fromSource ? path.join(process.env.BUILD_WORKSPACE_DIRECTORY, server.dir) : writableCopy(name, server.dir),
		stdio: 'inherit',
		env: { ...process.env, PORT: port, SKIP_FRAGMENTS: 'true', WRANGLER_SEND_METRICS: 'false' },
	});
	children.push(child);
	child.on('exit', (code) => {
		if (!stopping) {
			console.error(`[${name}] exited with code ${code}, stopping the other servers`);
			stop(1);
		}
	});
	await listening(port);
	console.log(`[${name}] http://localhost:${port}`);
}

const specs = process.argv.slice(2);
const isHost = (spec) => !servers[spec.replace('@source', '').split(':')[0]]?.dir.startsWith(fragments);
try {
	await Promise.all(specs.filter((spec) => !isHost(spec)).map(start));
	await Promise.all(specs.filter(isHost).map(start));
} catch (error) {
	console.error(error.message);
	stop(1);
}
