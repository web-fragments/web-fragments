// Spike: starts sample servers from their Bazel-built outputs: the fragments first, then the hosts.
//
//   serve.mjs <server>[:<port>][@source] ...     e.g. serve.mjs react-router qwik-v1 qwik-v2 express:0
//
// Fragments listen on port 0, so the operating system gives each a free port. A host listens on the given port, or on
// its default port. Every server prints its URL when it's ready; the fragments' URLs are passed to the hosts in the
// endpoint variables their gateways read. Only the hosts' output goes to stdout, so that a caller (such as Playwright's
// webServer.wait) finds the host's URL there. The fragments' output goes to stderr.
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
import { stripVTControlCharacters } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), 'wf-samples-'));

const vite = 'node_modules/vite/bin/vite.js';
const wrangler = 'node_modules/wrangler/bin/wrangler.js';
const tsx = 'node_modules/tsx/dist/cli.mjs';
const fragments = 'samples/pierced-react/fragments';

const servers = {
	// fragments, and the variables that tell the hosts' gateways where they run
	'react-router': {
		dir: `${fragments}/react-router`,
		endpoint: 'REACT_ROUTER_ENDPOINT',
		args: () => [vite, 'preview', '--port', '0'],
	},
	'qwik-v1': {
		dir: `${fragments}/qwik-v1`,
		endpoint: 'QWIK_V1_ENDPOINT',
		args: () => [wrangler, 'dev', '--port', '0', '--inspector-port', '0'],
	},
	'qwik-v2': {
		dir: `${fragments}/qwik-v2`,
		endpoint: 'QWIK_V2_ENDPOINT',
		args: () => [wrangler, 'dev', '--port', '0', '--inspector-port', '0'],
	},
	// hosts; the Node.js servers read their port from PORT
	express: { dir: 'samples/node-servers', port: 3005, args: () => [tsx, 'app/server/src/express.ts'] },
	connect: { dir: 'samples/node-servers', port: 3006, args: () => [tsx, 'app/server/src/connect.ts'] },
	'pierced-react-preview': { dir: 'samples/pierced-react', port: 4173, args: (p) => [vite, 'preview', '--port', p] },
	'pierced-react-dev': { dir: 'samples/pierced-react', port: 5173, args: (p) => [vite, 'dev', '--port', p] },
};

const children = [];
const endpoints = {};
let stopping = false;
function stop(code) {
	if (stopping) return;
	stopping = true;
	for (const child of children) child.kill('SIGTERM');
	setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop(0));
// A test runner that is killed can't stop its servers. Stop them when the process that started this one is gone.
const parent = process.ppid;
setInterval(() => process.ppid !== parent && stop(1), 1000).unref();
process.on('SIGTERM', () => stop(0));

function writableCopy(name, dir) {
	const from = path.join(root, dir);
	const to = path.join(tmp, name, dir);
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

async function start(spec) {
	const fromSource = spec.endsWith('@source');
	const [name, portOverride] = spec.replace('@source', '').split(':');
	const server = servers[name];
	if (!server) throw new Error(`Unknown server "${name}". Known servers: ${Object.keys(servers).join(', ')}`);
	const port = String(portOverride ?? server.port ?? 0);
	const child = spawn(process.execPath, server.args(port), {
		cwd: fromSource ? path.join(process.env.BUILD_WORKSPACE_DIRECTORY, server.dir) : writableCopy(name, server.dir),
		stdio: ['ignore', 'pipe', 'inherit'],
		// the hosts' gateways learn where the fragments run from the endpoint variables
		env: { ...process.env, ...endpoints, PORT: port, WRANGLER_SEND_METRICS: 'false' },
	});
	children.push(child);
	const url = await new Promise((resolve, reject) => {
		let output = '';
		child.stdout.on('data', (chunk) => {
			(server.endpoint ? process.stderr : process.stdout).write(chunk);
			output += stripVTControlCharacters(chunk.toString());
			// Vite prints "Local: <url>", wrangler "Ready on <url>", and the Node.js servers "Server running at <url>"
			const ready = output.match(/(?:Local:|Ready on|running at)\s+(http:\/\/localhost:\d+)\s*[/\n]/);
			if (ready) resolve(ready[1]);
		});
		child.on('exit', (code) => {
			reject(new Error(`[${name}] exited with code ${code}`));
			if (!stopping) {
				console.error(`[${name}] exited with code ${code}, stopping the other servers`);
				stop(1);
			}
		});
	});
	if (server.endpoint) endpoints[server.endpoint] = url;
	console.error(`[${name}] ${url}`);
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
