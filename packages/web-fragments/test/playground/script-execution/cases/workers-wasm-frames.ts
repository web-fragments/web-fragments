import { gzipSync } from 'node:zlib';
import type { CaseFile, CaseGroup, CaseRequest, ScriptCase } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';
const WASM_JS_API = 'https://webassembly.github.io/spec/js-api/';
const WASM_WEB_API = 'https://webassembly.github.io/spec/web-api/';
const WASM_ESM = 'https://webassembly.github.io/esm-integration/js-api/index.html';
const HOUDINI = 'https://drafts.css-houdini.org/';

// A minimal WebAssembly assembler: enough for modules whose sections are shorter than 128 bytes.
const wasm = (...sections: number[][]) => new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);
const section = (id: number, ...content: number[]) => [id, content.length, ...content];
const name = (text: string) => [text.length, ...Buffer.from(text)];

/** (module (import "env" "f" (func)) (memory (export "memory") 1) (func (export "run") (call 0))) */
const runWasm = wasm(
	section(1, 1, 0x60, 0, 0),
	section(2, 1, ...name('env'), ...name('f'), 0, 0),
	section(3, 1, 0),
	section(5, 1, 0, 1),
	section(7, 2, ...name('memory'), 2, 0, ...name('run'), 0, 1),
	section(10, 1, 4, 0, 0x10, 0, 0x0b),
);

/** (module (import "env" "wait" (func (result i32))) (func (export "run") (result i32) (call 0))) */
const waitWasm = wasm(
	section(1, 1, 0x60, 0, 1, 0x7f),
	section(2, 1, ...name('env'), ...name('wait'), 0, 0),
	section(3, 1, 0),
	section(7, 1, ...name('run'), 0, 1),
	section(10, 1, 4, 0, 0x10, 0, 0x0b),
);

/** (module (import "wasm:js-string" "length" (func (param externref) (result i32))) (export "length" (func 0))) */
const stringLengthWasm = wasm(
	section(1, 1, 0x60, 1, 0x6f, 1, 0x7f),
	section(2, 1, ...name('wasm:js-string'), ...name('length'), 0, 0),
	section(7, 1, ...name('length'), 0, 0),
);

/** A file that tells the page which destination the browser requested it with. */
const withDestination = (body: (destination: string) => string) => (request: CaseRequest) => ({
	body: body(String(request.headers['sec-fetch-dest'])),
	headers: { 'cache-control': 'no-store' },
});

const crossOriginIsolation = {
	'cross-origin-opener-policy': 'same-origin',
	'cross-origin-embedder-policy': 'require-corp',
};

const workers: ScriptCase[] = [
	{
		id: 'worker-classic-relative-url',
		title: "new Worker() resolves a relative URL against the page's URL, and runs without blocking the page",
		spec: `${HTML}workers.html#dom-worker`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			const worker = new Worker('js/worker.js');
			worker.onmessage = ({ data }) => log(data);
			log('page continues');
		</script>
	</head>
	<body></body>
</html>`,
		files: { 'js/worker.js': `postMessage(location.pathname + ' ' + typeof window);` },
		expected: ['page continues', '/script-execution/worker-classic-relative-url/js/worker.js undefined'],
	},
	{
		id: 'worker-module',
		title: 'A module worker runs after its static imports, and has no importScripts()',
		spec: `${HTML}webappapis.html#fetch-a-module-worker-script-tree`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const worker = new Worker(new URL('./js/worker.mjs', import.meta.url), { type: 'module' });
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'js/worker.mjs': `
				import './dependency.mjs';
				postMessage('worker');
				try {
					importScripts('classic.js');
				} catch (error) {
					postMessage(error.name);
				}
			`,
			'js/dependency.mjs': { body: `postMessage('dependency');`, delay: 100 },
			'js/classic.js': `postMessage('classic');`,
		},
		expected: ['dependency', 'worker', 'TypeError'],
	},
	{
		id: 'worker-ignores-page-import-map',
		title: "The page's import map applies to the page's modules, but not to its workers",
		spec: `${HTML}webappapis.html#resolve-a-module-specifier`,
		html: `<!doctype html>
<html>
	<head>
		<script type="importmap">
			{ "imports": { "mapped": "./mapped.mjs" } }
		</script>
	</head>
	<body>
		<script type="module">
			const { value } = await import('mapped');
			log('page', value);
			const worker = new Worker('worker.mjs', { type: 'module' });
			worker.onmessage = ({ data }) => log('worker', data);
		</script>
	</body>
</html>`,
		files: {
			'mapped.mjs': `export const value = 'mapped';`,
			'worker.mjs': `
				import('mapped').then(
					({ value }) => postMessage(value),
					(error) => postMessage(error.name),
				);
			`,
		},
		expected: ['page mapped', 'worker TypeError'],
	},
	{
		id: 'worker-base-element',
		title: 'new Worker() and new SharedWorker() resolve relative URLs against the <base> element',
		spec: `${HTML}urls-and-fetching.html#document-base-url`,
		html: `<!doctype html>
<html>
	<head>
		<base href="assets/" />
	</head>
	<body>
		<script>
			const worker = new Worker('worker.js');
			worker.onmessage = ({ data }) => {
				log(data);
				const { port } = new SharedWorker('shared-worker.js');
				port.onmessage = ({ data }) => log(data);
			};
		</script>
	</body>
</html>`,
		files: {
			'assets/worker.js': `postMessage('assets/worker.js');`,
			'assets/shared-worker.js': `onconnect = ({ ports }) => ports[0].postMessage('assets/shared-worker.js');`,
			'worker.js': `postMessage('worker.js');`,
			'shared-worker.js': `onconnect = ({ ports }) => ports[0].postMessage('shared-worker.js');`,
		},
		expected: ['assets/worker.js', 'assets/shared-worker.js'],
	},
	{
		id: 'worker-url-after-pushstate',
		title: "new Worker() resolves a relative URL against the page's current URL, also after history.pushState()",
		spec: `${HTML}workers.html#dom-worker`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			history.pushState(null, '', 'nested/page');
			const worker = new Worker('worker.js');
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'worker.js': `postMessage('worker.js');`,
			'nested/worker.js': `postMessage('nested/worker.js');`,
		},
		expected: ['nested/worker.js'],
	},
	{
		id: 'worker-blob-url',
		title: "A worker from a blob: URL has the page's origin, but can't resolve relative URLs",
		spec: `${HTML}workers.html#run-a-worker`,
		html: `<!doctype html>
<html>
	<body>
		<script type="text/js-worker" id="source">
			postMessage(origin);
			try {
				importScripts('script.js');
			} catch (error) {
				postMessage(error.name);
			}
		</script>
		<script>
			const source = document.getElementById('source').textContent;
			const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
			worker.onmessage = ({ data }) => log(data === location.origin ? 'same origin' : data);
		</script>
	</body>
</html>`,
		expected: ['same origin', 'SyntaxError'],
	},
	{
		id: 'worker-data-url',
		title: 'A worker from a data: URL runs with an opaque origin',
		spec: `${HTML}workers.html#set-up-a-worker-environment-settings-object`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('data:text/javascript,postMessage(origin)');
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		expected: ['null'],
	},
	{
		id: 'worker-importscripts',
		title: "importScripts() runs scripts synchronously and in order, resolved against the worker's URL",
		spec: `${HTML}workers.html#import-scripts-into-worker-global-scope`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('js/worker.js');
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'js/worker.js': `
				importScripts('a.js', 'b.js');
				postMessage('worker');
			`,
			'js/a.js': { body: `postMessage('a');`, delay: 100 },
			'js/b.js': `postMessage('b');`,
		},
		expected: ['a', 'b', 'worker'],
	},
	{
		id: 'worker-importscripts-cross-origin-and-mime-type',
		title: 'importScripts() loads cross-origin scripts, and throws for files that are not JavaScript',
		spec: `${HTML}workers.html#import-scripts-into-worker-global-scope`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('worker.js');
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'worker.js': `
				const path = '/script-execution/worker-importscripts-cross-origin-and-mime-type/';
				importScripts('{{cross-origin}}' + path + 'cross-origin.js');
				try {
					importScripts('script.txt');
				} catch (error) {
					postMessage(error.name);
				}
			`,
			'cross-origin.js': `postMessage('cross-origin');`,
			'script.txt': `postMessage('text');`,
		},
		expected: ['cross-origin', 'NetworkError'],
	},
	{
		id: 'worker-nested',
		title: "A worker can start another worker, whose URL is resolved against the first worker's URL",
		spec: `${HTML}workers.html#run-a-worker`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('js/outer.js');
			worker.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'js/outer.js': `
				const inner = new Worker('inner.js');
				inner.onmessage = ({ data }) => postMessage('outer got ' + data);
			`,
			'js/inner.js': `postMessage('js/inner.js');`,
			'inner.js': `postMessage('inner.js');`,
		},
		expected: ['outer got js/inner.js'],
	},
	{
		id: 'worker-dynamic-import',
		title: 'import() works in classic and in module workers',
		spec: `${HTML}webappapis.html#hostloadimportedmodule`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const classicWorker = new Worker('js/worker.js');
			classicWorker.onmessage = ({ data }) => {
				log('classic', data);
				const moduleWorker = new Worker('js/worker.js', { type: 'module' });
				moduleWorker.onmessage = ({ data }) => log('module', data);
			};
		</script>
	</body>
</html>`,
		files: {
			'js/worker.js': `import('./dependency.mjs').then(({ value }) => postMessage(value));`,
			'js/dependency.mjs': `export const value = 'js/dependency.mjs';`,
		},
		expected: ['classic js/dependency.mjs', 'module js/dependency.mjs'],
	},
	{
		id: 'script-and-worker-request-destinations',
		title: 'The server can tell from the Sec-Fetch-Dest header what a script is requested for',
		spec: 'https://www.w3.org/TR/fetch-metadata/#sec-fetch-dest-header',
		html: `<!doctype html>
<html>
	<head>
		<script src="classic.js"></script>
	</head>
	<body>
		<script type="module">
			import destination from './module.mjs';
			log('module', destination);

			const response = await fetch('data.txt');
			log('fetch', await response.text());

			const worker = new Worker('worker.js');
			await new Promise((resolve) => {
				worker.onmessage = ({ data }) => resolve(log('worker', data));
			});

			const { port } = new SharedWorker('shared-worker.js');
			port.onmessage = ({ data }) => log('shared worker', data);
		</script>
	</body>
</html>`,
		files: {
			'classic.js': withDestination((destination) => `log('classic', '${destination}');`),
			'module.mjs': withDestination((destination) => `export default '${destination}';`),
			'data.txt': withDestination((destination) => destination),
			'worker.js': withDestination((destination) => `postMessage('${destination}');`),
			'shared-worker.js': withDestination(
				(destination) => `onconnect = ({ ports }) => ports[0].postMessage('${destination}');`,
			),
		},
		expected: ['classic script', 'module script', 'fetch empty', 'worker worker', 'shared worker sharedworker'],
	},
	{
		id: 'json-module-request-destination',
		title: 'A JSON module is requested with the destination json',
		spec: `${HTML}webappapis.html#fetch-destination-from-module-type`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			import { destination } from './reexport.mjs';
			log(destination);
		</script>
	</body>
</html>`,
		files: {
			'reexport.mjs': `
				import data from './data.json' with { type: 'json' };
				export const { destination } = data;
			`,
			'data.json': withDestination((destination) => JSON.stringify({ destination })),
		},
		expected: ['json'],
	},
	{
		id: 'worker-load-error-event',
		title: "An error event fires on the Worker when its script is missing or doesn't parse",
		spec: `${HTML}workers.html#worker-processing-model`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const missing = new Worker('missing.js');
			missing.addEventListener('error', () => {
				log('missing');
				const invalid = new Worker('syntax-error.js');
				invalid.onmessage = ({ data }) => log(data);
				invalid.addEventListener('error', (event) => {
					event.preventDefault();
					log('syntax error');
				});
			});
		</script>
	</body>
</html>`,
		files: { 'syntax-error.js': `postMessage('ran'); )` },
		expected: ['missing', 'syntax error'],
	},
	{
		id: 'worker-mime-type',
		title: "A worker whose script isn't served as JavaScript doesn't run, and fires an error event",
		spec: `${HTML}webappapis.html#fetch-a-classic-worker-script`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('page.html');
			worker.onmessage = ({ data }) => log(data);
			worker.onerror = ({ type }) => log(type);
		</script>
	</body>
</html>`,
		files: { 'page.html': `postMessage('ran');` },
		expected: ['error'],
		// Chromium runs classic workers that are served as text or JSON; it rejects images, for example
		native: { chromium: ['ran'] },
	},
	{
		id: 'worker-uncaught-error-reaches-window',
		title: "An uncaught error in a worker fires error events in the worker, on the Worker and on the page's window",
		spec: `${HTML}webappapis.html#report-an-exception`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('error', () => log('window listener'));
			window.onerror = () => log('window.onerror');
			const worker = new Worker('worker.js');
			worker.onmessage = ({ data }) => log(data);
			worker.onerror = () => log('worker.onerror');
		</script>
	</body>
</html>`,
		files: {
			'worker.js': `
				self.onerror = () => postMessage('onerror in the worker');
				throw new Error('uncaught');
			`,
		},
		expected: ['onerror in the worker', 'worker.onerror', 'window listener', 'window.onerror'],
	},
	{
		id: 'worker-terminated-with-its-document',
		title: 'A worker runs until the document whose window created it is destroyed',
		spec: `${HTML}workers.html#the-worker's-lifetime`,
		html: `<!doctype html>
<html>
	<body>
		<iframe srcdoc="<p>frame</p>"></iframe>
		<script type="module">
			const frame = document.querySelector('iframe');
			const ticks = { page: 0, frame: 0 };
			const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			const url = new URL('worker.js', location.href).href;
			new BroadcastChannel('ticks').onmessage = ({ data }) => ticks[data]++;

			if (frame.contentDocument?.URL !== 'about:srcdoc' || frame.contentDocument.readyState !== 'complete') {
				await new Promise((resolve) => (frame.onload = resolve));
			}
			window.pageWorker = new Worker(url, { name: 'page' });
			frame.contentWindow.frameWorker = new frame.contentWindow.Worker(url, { name: 'frame' });
			while (!ticks.page || !ticks.frame) await wait(20);
			log('both workers run');

			frame.remove();
			await wait(200);
			ticks.page = ticks.frame = 0;
			await wait(200);
			log('page', ticks.page > 0, 'frame', ticks.frame > 0);
		</script>
	</body>
</html>`,
		files: {
			'worker.js': `
				const channel = new BroadcastChannel('ticks');
				setInterval(() => channel.postMessage(name), 20);
			`,
		},
		settle: 700,
		expected: ['both workers run', 'page true frame false'],
	},
	{
		id: 'sharedworker-same-instance',
		title: 'Shared workers with the same URL and name share one global scope',
		spec: `${HTML}workers.html#dom-sharedworker`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			for (const name of ['a', 'a', 'b']) {
				const { port } = new SharedWorker('worker.js', name);
				await new Promise((resolve) => {
					port.onmessage = ({ data }) => resolve(log(data));
				});
			}
		</script>
	</body>
</html>`,
		files: {
			'worker.js': `
				let connections = 0;
				onconnect = ({ ports }) => ports[0].postMessage(name + ' ' + ++connections);
			`,
		},
		expected: ['a 1', 'a 2', 'b 1'],
	},
	{
		id: 'sharedworker-module',
		title: 'A shared worker can be a module, and connecting to it with another type fires an error event',
		spec: `${HTML}workers.html#dom-sharedworker`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new SharedWorker('worker.mjs', { name: 'a', type: 'module' });
			worker.port.onmessage = ({ data }) => {
				log(data);
				const classicWorker = new SharedWorker('worker.mjs', { name: 'a', type: 'classic' });
				classicWorker.onerror = (event) => log(event.type);
			};
		</script>
	</body>
</html>`,
		files: {
			'worker.mjs': `
				import { value } from './dependency.mjs';
				onconnect = ({ ports }) => ports[0].postMessage(value);
			`,
			'dependency.mjs': `export const value = 'dependency';`,
		},
		expected: ['dependency', 'error'],
	},
	{
		id: 'sharedworker-blob-and-data-url',
		title: "A shared worker from a blob: URL has the page's origin, and one from a data: URL an opaque origin",
		spec: `${HTML}workers.html#dom-sharedworker`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const source = 'onconnect = ({ ports }) => ports[0].postMessage(origin)';
			const blob = new Blob([source], { type: 'text/javascript' });
			const blobWorker = new SharedWorker(URL.createObjectURL(blob));
			blobWorker.port.onmessage = ({ data }) => {
				log('blob:', data === location.origin ? 'same origin' : data);
				const dataWorker = new SharedWorker('data:text/javascript,' + encodeURIComponent(source));
				dataWorker.port.onmessage = ({ data }) => log('data:', data);
			};
		</script>
	</body>
</html>`,
		expected: ['blob: same origin', 'data: null'],
	},
	...[
		{ suffix: 'response-header', delivery: 'the response header of the page', fragmentRealmHeaders: undefined },
		{
			suffix: 'response-and-iframe-header',
			delivery: 'the response header of the page and fragmentRealmHeaders',
			fragmentRealmHeaders: { 'content-security-policy': "worker-src 'none'" },
		},
	].map(({ suffix, delivery, fragmentRealmHeaders }): ScriptCase => ({
		id: `worker-csp-${suffix}`,
		title: `The page's worker-src policy decides whether a worker can start (policy in ${delivery})`,
		spec: 'https://www.w3.org/TR/CSP3/#directive-worker-src',
		html: `<!doctype html>
<html>
	<body>
		<script>
			const worker = new Worker('worker.js');
			worker.onmessage = ({ data }) => log(data);
			worker.onerror = ({ type }) => log(type);
		</script>
	</body>
</html>`,
		files: { 'worker.js': `postMessage('ran');` },
		headers: { 'content-security-policy': "worker-src 'none'" },
		fragmentRealmHeaders,
		expected: ['error'],
	})),
	{
		id: 'worker-trusted-types',
		title: 'With Trusted Types required, the Worker constructor takes a TrustedScriptURL, but no string',
		spec: `${HTML}workers.html#dom-worker`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			try {
				new Worker('worker.js').onmessage = ({ data }) => log('string', data);
			} catch (error) {
				log(error.name);
			}
			const policy = trustedTypes.createPolicy('workers', { createScriptURL: (url) => url });
			const worker = new Worker(policy.createScriptURL('worker.js'));
			worker.onmessage = ({ data }) => log('TrustedScriptURL', data);
		</script>
	</body>
</html>`,
		files: { 'worker.js': `postMessage('ran');` },
		headers: { 'content-security-policy': "require-trusted-types-for 'script'" },
		fragmentRealmHeaders: { 'content-security-policy': "require-trusted-types-for 'script'" },
		expected: ['TypeError', 'TrustedScriptURL ran'],
	},
	{
		id: 'worker-shared-memory',
		title: 'A cross-origin isolated page can share WebAssembly memory with its workers',
		spec: `${HTML}webappapis.html#concept-settings-object-cross-origin-isolated-capability`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			log(crossOriginIsolated);
			const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
			const numbers = new Int32Array(memory.buffer);
			const worker = new Worker('worker.js');
			worker.onmessage = () => log(numbers[0]);
			worker.postMessage(memory);
		</script>
	</body>
</html>`,
		files: {
			'worker.js': {
				body: `
					onmessage = ({ data: memory }) => {
						new Int32Array(memory.buffer)[0] = 42;
						postMessage('done');
					};
				`,
				headers: crossOriginIsolation,
			},
		},
		headers: crossOriginIsolation,
		fragmentRealmHeaders: crossOriginIsolation,
		expected: ['true', '42'],
	},
	{
		id: 'audio-worklet',
		title: "audioWorklet.addModule() resolves against the page's URL, and runs the module with its static imports",
		spec: `${HTML}worklets.html#dom-worklet-addmodule`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const context = new OfflineAudioContext(1, 128, 44100);
			await context.audioWorklet.addModule('js/processor.mjs');
			log('module added');
			const node = new AudioWorkletNode(context, 'processor');
			node.port.onmessage = ({ data }) => log(data);
			node.connect(context.destination);
			await context.startRendering();
		</script>
	</body>
</html>`,
		files: {
			'js/processor.mjs': `
				import { value } from './dependency.mjs';
				registerProcessor('processor', class extends AudioWorkletProcessor {
					constructor() {
						super();
						this.port.postMessage(value + ' ' + typeof window);
					}
					process() {
						return false;
					}
				});
			`,
			'js/dependency.mjs': `export const value = 'dependency';`,
		},
		expected: ['module added', 'dependency undefined'],
	},
	{
		id: 'audio-worklet-dynamic-import',
		title: 'import() is rejected in a worklet',
		spec: `${HTML}webappapis.html#hostloadimportedmodule`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const context = new OfflineAudioContext(1, 128, 44100);
			await context.audioWorklet.addModule('processor.mjs');
			const node = new AudioWorkletNode(context, 'processor');
			node.port.onmessage = ({ data }) => log(data);
		</script>
	</body>
</html>`,
		files: {
			'processor.mjs': `
				registerProcessor('processor', class extends AudioWorkletProcessor {
					constructor() {
						super();
						import('./dependency.mjs').then(
							() => this.port.postMessage('imported'),
							(error) => this.port.postMessage(error.name),
						);
					}
					process() {
						return false;
					}
				});
			`,
			'dependency.mjs': ``,
		},
		expected: ['TypeError'],
	},
];

const webAssembly: ScriptCase[] = [
	{
		id: 'wasm-instantiate-bytes',
		title: "WebAssembly compiled from bytes calls the page's functions, and its exports belong to the page's realm",
		spec: `${WASM_JS_API}#dom-webassembly-instantiate`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const bytes = new Uint8Array([${runWasm.join(', ')}]);
			const imports = { env: { f: () => log('called by wasm') } };

			const { module, instance } = await WebAssembly.instantiate(bytes, imports);
			instance.exports.run();
			log(module instanceof WebAssembly.Module);
			log(instance.exports.run instanceof Function);
			log(instance.exports.memory.buffer instanceof ArrayBuffer);

			new WebAssembly.Instance(new WebAssembly.Module(bytes), imports).exports.run();

			const error = await WebAssembly.compile(new Uint8Array(8)).catch((error) => error);
			log(error instanceof WebAssembly.CompileError, error instanceof Error);
		</script>
	</body>
</html>`,
		expected: ['called by wasm', 'true', 'true', 'true', 'called by wasm', 'true true'],
	},
	{
		id: 'wasm-instantiate-streaming',
		title: 'instantiateStreaming() needs an ok response with the application/wasm content type',
		spec: `${WASM_WEB_API}#dom-webassembly-instantiatestreaming`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			for (const url of ['run.wasm', 'octet-stream.bin', 'not-found.wasm']) {
				const imports = { env: { f: () => log(url, 'called by wasm') } };
				try {
					const { instance } = await WebAssembly.instantiateStreaming(fetch(url), imports);
					instance.exports.run();
				} catch (error) {
					log(url, error.name);
				}
			}
		</script>
	</body>
</html>`,
		files: {
			'run.wasm': { body: runWasm },
			'octet-stream.bin': { body: runWasm },
			'not-found.wasm': { body: runWasm, status: 404 },
		},
		expected: ['run.wasm called by wasm', 'octet-stream.bin TypeError', 'not-found.wasm TypeError'],
	},
	{
		id: 'wasm-instantiate-streaming-gzip',
		title: 'instantiateStreaming() takes a compressed response',
		spec: `${WASM_WEB_API}#dom-webassembly-instantiatestreaming`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const response = await fetch('run.wasm');
			log(response.headers.get('content-type'));
			const imports = { env: { f: () => log('called by wasm') } };
			const { instance } = await WebAssembly.instantiateStreaming(response, imports);
			instance.exports.run();
		</script>
	</body>
</html>`,
		files: { 'run.wasm': { body: gzipSync(runWasm), headers: { 'content-encoding': 'gzip' } } },
		expected: ['application/wasm', 'called by wasm'],
	},
	{
		id: 'wasm-fetch-base-element',
		title: 'fetch() of a WebAssembly file resolves its URL against the <base> element',
		spec: `${HTML}urls-and-fetching.html#document-base-url`,
		html: `<!doctype html>
<html>
	<head>
		<base href="assets/" />
	</head>
	<body>
		<script type="module">
			const imports = { env: { f: () => log('called by wasm') } };
			const { instance } = await WebAssembly.instantiateStreaming(fetch('run.wasm'), imports);
			instance.exports.run();
		</script>
	</body>
</html>`,
		files: { 'assets/run.wasm': { body: runWasm } },
		expected: ['called by wasm'],
	},
	...[
		{ suffix: 'response-header', delivery: 'the response header of the page', fragmentRealmHeaders: undefined },
		{
			suffix: 'response-and-iframe-header',
			delivery: 'the response header of the page and fragmentRealmHeaders',
			fragmentRealmHeaders: { 'content-security-policy': "script-src 'self' 'unsafe-inline'" },
		},
	].map(({ suffix, delivery, fragmentRealmHeaders }): ScriptCase => ({
		id: `wasm-csp-${suffix}`,
		title: `A script-src policy without 'wasm-unsafe-eval' blocks WebAssembly (policy in ${delivery})`,
		spec: 'https://www.w3.org/TR/CSP3/#can-compile-wasm-bytes',
		html: `<!doctype html>
<html>
	<body>
		<script>
			const bytes = new Uint8Array([${runWasm.join(', ')}]);
			WebAssembly.compile(bytes).then(
				() => log('compiled'),
				(error) => log(error.name),
			);
		</script>
	</body>
</html>`,
		headers: { 'content-security-policy': "script-src 'self' 'unsafe-inline'" },
		fragmentRealmHeaders,
		expected: ['CompileError'],
	})),
	{
		id: 'wasm-csp-wasm-unsafe-eval',
		title: "'wasm-unsafe-eval' in the script-src policy allows WebAssembly",
		spec: 'https://www.w3.org/TR/CSP3/#can-compile-wasm-bytes',
		html: `<!doctype html>
<html>
	<body>
		<script>
			const bytes = new Uint8Array([${runWasm.join(', ')}]);
			WebAssembly.compile(bytes).then(
				() => log('compiled'),
				(error) => log(error.name),
			);
		</script>
	</body>
</html>`,
		headers: { 'content-security-policy': "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" },
		fragmentRealmHeaders: { 'content-security-policy': "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" },
		expected: ['compiled'],
	},
	{
		id: 'wasm-promise-integration',
		title: 'WebAssembly.promising() suspends WebAssembly until the promise of an import settles',
		spec: 'https://webassembly.github.io/js-promise-integration/js-api/index.html#dom-webassembly-promising',
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const wait = new WebAssembly.Suspending(async () => {
				log('import called');
				await new Promise((resolve) => setTimeout(resolve, 50));
				return 42;
			});
			const { instance } = await WebAssembly.instantiateStreaming(fetch('wait.wasm'), { env: { wait } });
			const promise = WebAssembly.promising(instance.exports.run)();
			log(promise instanceof Promise);
			log(await promise);
		</script>
	</body>
</html>`,
		files: { 'wait.wasm': { body: waitWasm } },
		expected: ['import called', 'true', '42'],
	},
	{
		id: 'wasm-js-string-builtins',
		title: "WebAssembly compiled with the js-string builtins works with the page's strings",
		spec: `${WASM_JS_API}#dictdef-webassemblycompileoptions`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const options = { builtins: ['js-string'] };
			const { instance } = await WebAssembly.instantiateStreaming(fetch('string-length.wasm'), {}, options);
			log(instance.exports.length('four'));
		</script>
	</body>
</html>`,
		files: { 'string-length.wasm': { body: stringLengthWasm } },
		expected: ['4'],
	},
	{
		id: 'unsupported-import-syntax-skips-one-script',
		title: "Import syntax that a browser can't parse fails only the script that uses it",
		spec: `${HTML}webappapis.html#creating-a-javascript-module-script`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
		</script>
		<script type="module">
			import unknownphase something from './module.mjs';
			log('unknown phase');
		</script>
		<script type="module">
			log('next module');
		</script>
	</head>
	<body></body>
</html>`,
		files: { 'module.mjs': `log('imported');` },
		expected: ['next module', 'DOMContentLoaded'],
	},
];

const modules: ScriptCase[] = [
	{
		id: 'json-module',
		title: 'Static and dynamic imports of a JSON module share one object of the page',
		spec: `${HTML}webappapis.html#creating-a-json-module-script`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			import data from './data.json' with { type: 'json' };
			log(data.name, data instanceof Object);
			const module = await import('./data.json', { with: { type: 'json' } });
			log(module.default === data);
		</script>
	</body>
</html>`,
		files: { 'data.json': `{ "name": "value" }` },
		expected: ['value true', 'true'],
	},
	{
		id: 'json-module-needs-type-attribute',
		title: 'A JSON file imported without the type attribute, or with a JavaScript content type, fails to load',
		spec: `${HTML}webappapis.html#fetch-a-single-module-script`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			await import('./data.json').catch((error) => log(error.name));
			await import('./data.js', { with: { type: 'json' } }).catch((error) => log(error.name));
			log('done');
		</script>
	</body>
</html>`,
		files: { 'data.json': `{}`, 'data.js': `{}` },
		expected: ['TypeError', 'TypeError', 'done'],
	},
	{
		id: 'css-module-adopted-by-document',
		title: 'A CSS module is a CSSStyleSheet of the page that its document can adopt',
		spec: `${HTML}webappapis.html#creating-a-css-module-script`,
		html: `<!doctype html>
<html>
	<body>
		<p>text</p>
		<script type="module">
			import sheet from './style.css' with { type: 'css' };
			log(sheet instanceof CSSStyleSheet);
			document.adoptedStyleSheets = [sheet];
			log(getComputedStyle(document.querySelector('p')).color);
		</script>
	</body>
</html>`,
		files: { 'style.css': `p { color: rgb(1, 2, 3); }` },
		expected: ['true', 'rgb(1, 2, 3)'],
		native: { webkit: 'unsupported' },
	},
	{
		id: 'css-module-adopted-by-shadow-root',
		title: 'A shadow root in the page can adopt a CSS module',
		spec: `${HTML}webappapis.html#creating-a-css-module-script`,
		html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script type="module">
			import sheet from './style.css' with { type: 'css' };
			const root = document.querySelector('div').attachShadow({ mode: 'open' });
			root.innerHTML = '<p>text</p>';
			root.adoptedStyleSheets = [sheet];
			log(getComputedStyle(root.querySelector('p')).color);
		</script>
	</body>
</html>`,
		files: { 'style.css': `p { color: rgb(1, 2, 3); }` },
		expected: ['rgb(1, 2, 3)'],
		native: { webkit: 'unsupported' },
	},
	{
		id: 'text-module',
		title: 'A text module is the unchanged text of a file, whatever its content type',
		spec: `${HTML}webappapis.html#creating-a-text-module-script`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			import text from './template.html' with { type: 'text' };
			log(text);
		</script>
	</body>
</html>`,
		files: { 'template.html': `<html><body><script>log('ran')</script></body></html>` },
		expected: [`<html><body><script>log('ran')</script></body></html>`],
	},
	{
		id: 'modulepreload-reused-by-import',
		title: 'A modulepreload link fetches a module without running it, and a later import uses it',
		spec: `${HTML}links.html#link-type-modulepreload`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			const linkEvent = async ({ type, target }) => {
				log(type, target.rel);
				const importedAt = Date.now();
				const { requestedAt } = await import('./module.mjs');
				log(requestedAt < importedAt ? 'requested once' : 'requested again');
			};
		</script>
		<link rel="modulepreload" href="module.mjs" onload="linkEvent(event)" onerror="linkEvent(event)" />
	</head>
	<body></body>
</html>`,
		files: {
			'module.mjs': () => ({
				body: `log('module runs'); export const requestedAt = ${Date.now()};`,
				delay: 100,
				headers: { 'cache-control': 'no-store' },
			}),
		},
		expected: ['load modulepreload', 'module runs', 'requested once'],
	},
	{
		id: 'modulepreload-json',
		title: 'A modulepreload link with as="json" preloads a JSON module',
		spec: `${HTML}links.html#link-type-modulepreload`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			const linkEvent = async ({ type }) => {
				log(type);
				const importedAt = Date.now();
				const { default: data } = await import('./data.json', { with: { type: 'json' } });
				log(data.requestedAt < importedAt ? 'requested once' : 'requested again');
			};
		</script>
		<link rel="modulepreload" as="json" href="data.json" onload="linkEvent(event)" onerror="linkEvent(event)" />
	</head>
	<body></body>
</html>`,
		files: {
			'data.json': () => ({
				body: JSON.stringify({ requestedAt: Date.now() }),
				delay: 100,
				headers: { 'cache-control': 'no-store' },
			}),
		},
		expected: ['load', 'requested once'],
		// Firefox only preloads JavaScript modules
		native: { firefox: ['error', 'requested again'] },
	},
	{
		id: 'modulepreload-completed-after-insertion',
		title: 'A modulepreload link starts loading when its href or rel is set after it was inserted',
		spec: `${HTML}links.html#link-type-modulepreload`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			const steps = {
				'href last': (link) => {
					link.rel = 'modulepreload';
					document.head.append(link);
					link.href = 'a.mjs';
				},
				'rel last': (link) => {
					link.href = 'b.mjs';
					document.head.append(link);
					link.rel = 'modulepreload';
				},
			};
			for (const [name, run] of Object.entries(steps)) {
				const link = document.createElement('link');
				const event = new Promise((resolve) => (link.onload = link.onerror = resolve));
				const timeout = new Promise((resolve) => setTimeout(resolve, 300, { type: 'no event' }));
				run(link);
				log(name, (await Promise.race([event, timeout])).type);
			}
		</script>
	</body>
</html>`,
		files: { 'a.mjs': '', 'b.mjs': '' },
		expected: ['href last load', 'rel last load'],
	},
	{
		id: 'modulepreload-rel-tokens',
		title: 'The rel attribute of a modulepreload link is a case-insensitive list of tokens',
		spec: `${HTML}links.html#link-type-modulepreload`,
		html: `<!doctype html>
<html>
	<head>
		<link rel="ModulePreload" href="a.mjs" onload="log('mixed case')" />
		<link rel="nofollow modulepreload" href="b.mjs" onload="log('list')" />
	</head>
	<body></body>
</html>`,
		files: { 'a.mjs': '', 'b.mjs': { body: '', delay: 100 } },
		expected: ['mixed case', 'list'],
		// Firefox ignores modulepreload next to other tokens
		native: { firefox: ['mixed case'] },
	},
	{
		id: 'preload-reused-by-wasm-fetch',
		title: 'fetch() of a WebAssembly file uses the response of a preload link',
		spec: `${HTML}links.html#link-type-preload`,
		html: `<!doctype html>
<html>
	<head>
		<link rel="preload" as="fetch" crossorigin href="run.wasm" />
	</head>
	<body>
		<script>
			const useFile = async () => {
				const fetchedAt = Date.now();
				const response = await fetch('run.wasm');
				const requestedAt = Number(response.headers.get('x-requested-at'));
				log(requestedAt < fetchedAt ? 'requested once' : 'requested again');
				const imports = { env: { f: () => log('called by wasm') } };
				const { instance } = await WebAssembly.instantiateStreaming(response, imports);
				instance.exports.run();
			};
			window.addEventListener('load', () => setTimeout(useFile, 600));
		</script>
	</body>
</html>`,
		files: {
			'run.wasm': (): CaseFile => ({
				body: runWasm,
				headers: { 'cache-control': 'no-store', 'x-requested-at': String(Date.now()) },
			}),
		},
		settle: 900,
		expected: ['requested once', 'called by wasm'],
		// WebKit loads the preload link, but fetch() and XMLHttpRequest request the file again
		native: { webkit: ['requested again', 'called by wasm'] },
	},
	{
		id: 'module-blob-url',
		title: 'A module script from a blob: URL runs, even when the URL is revoked right after the insertion',
		spec: `${HTML}webappapis.html#fetch-a-module-script-tree`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			window.pageGlobal = true;
			const source = \`
				log(import.meta.url.slice(0, 5), typeof pageGlobal);
				import('./relative.mjs').catch((error) => log(error.name));
			\`;
			const script = document.createElement('script');
			script.type = 'module';
			script.src = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
			document.body.append(script);
			URL.revokeObjectURL(script.src);
		</script>
	</body>
</html>`,
		files: { 'relative.mjs': '' },
		expected: ['blob: boolean', 'TypeError'],
	},
	{
		id: 'module-data-url',
		title: 'A module script from a data: URL runs in the page',
		spec: `${HTML}webappapis.html#fetch-a-module-script-tree`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.pageGlobal = true;
		</script>
		<script type="module" src="data:text/javascript,log(import.meta.url.slice(0,5),typeof pageGlobal)"></script>
	</head>
	<body></body>
</html>`,
		expected: ['data: boolean'],
	},
	{
		id: 'dynamic-import-blob-and-data-url',
		title: 'import() loads modules from blob: and data: URLs',
		spec: `${HTML}webappapis.html#hostloadimportedmodule`,
		html: `<!doctype html>
<html>
	<body>
		<script type="module">
			window.pageGlobal = true;
			const source = 'log(import.meta.url.slice(0, 5), typeof pageGlobal)';
			await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
			await import('data:text/javascript,' + encodeURIComponent(source));
		</script>
	</body>
</html>`,
		expected: ['blob: boolean', 'data: boolean'],
	},
	{
		id: 'module-single-evaluation',
		title: 'A module is evaluated once, however many scripts and imports load it',
		spec: `${HTML}webappapis.html#hostloadimportedmodule`,
		html: `<!doctype html>
<html>
	<head>
		<script type="module" src="module.mjs"></script>
		<script type="module" src="module.mjs"></script>
		<script type="module">
			import { id } from './module.mjs';
			const dynamicImport = await import('./module.mjs');
			log('same instance', dynamicImport.id === id);
		</script>
	</head>
	<body></body>
</html>`,
		files: { 'module.mjs': `log('evaluated'); export const id = {};` },
		expected: ['evaluated', 'same instance true'],
	},
];

const nestedDocuments: ScriptCase[] = [
	{
		id: 'iframe-src-same-origin',
		title: "An iframe loads another page of the same site, and runs that page's scripts once",
		spec: `${HTML}iframe-embed-object.html#shared-attribute-processing-steps-for-iframe-and-frame-elements`,
		html: `<!doctype html>
<html>
	<body>
		<iframe src="child.html"></iframe>
	</body>
</html>`,
		files: {
			'child.html': `<!doctype html><title>child</title><script>log(document.title, location.pathname);</script>`,
		},
		expected: ['child:child /script-execution/iframe-src-same-origin/child.html'],
	},
	{
		id: 'iframe-src-cross-origin',
		title: 'A cross-origin iframe runs its scripts, unless its sandbox disallows them',
		spec: `${HTML}iframe-embed-object.html#attr-iframe-sandbox`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('message', ({ data }) => log(data));
		</script>
	</head>
	<body>
		<iframe src="{{cross-origin}}/script-execution/iframe-src-cross-origin/child.html?no-scripts" sandbox></iframe>
		<iframe src="{{cross-origin}}/script-execution/iframe-src-cross-origin/child.html?plain"></iframe>
		<iframe
			src="{{cross-origin}}/script-execution/iframe-src-cross-origin/child.html?sandboxed"
			sandbox="allow-scripts"
		></iframe>
	</body>
</html>`,
		files: {
			'child.html': {
				body: `<!doctype html><script>
					parent.postMessage(location.search + (origin === 'null' ? ' opaque origin' : ' own origin'), '*');
				</script>`,
				delay: 300,
			},
		},
		expected: [['?plain own origin', '?sandboxed opaque origin']],
	},
	{
		id: 'iframe-src-base-element',
		title: 'The src of an iframe is resolved against the <base> element of the page',
		spec: `${HTML}urls-and-fetching.html#document-base-url`,
		html: `<!doctype html>
<html>
	<head>
		<base href="{{cross-origin}}/script-execution/iframe-src-base-element/assets/" />
		<script>
			window.addEventListener('message', ({ data }) => log(data));
		</script>
	</head>
	<body>
		<iframe src="child.html"></iframe>
	</body>
</html>`,
		files: {
			'assets/child.html': {
				body: `<!doctype html><script>parent.postMessage(location.pathname, '*');</script>`,
				delay: 300,
			},
		},
		expected: ['/script-execution/iframe-src-base-element/assets/child.html'],
	},
	{
		id: 'iframe-srcdoc-scripts',
		title: 'Scripts in an iframe srcdoc run in the nested window, in document order',
		spec: `${HTML}iframe-embed-object.html#attr-iframe-srcdoc`,
		html: `<!doctype html>
<html>
	<body>
		<iframe
			srcdoc="
				<script>var value = 1; log('first')</script>
				<script src='external.js'></script>
				<script>log('last', value, window !== parent)</script>
			"
		></iframe>
	</body>
</html>`,
		files: { 'external.js': { body: `log('external', ++value);`, delay: 100 } },
		expected: ['child:first', 'child:external 2', 'child:last 2 true'],
	},
	{
		id: 'iframe-srcdoc-base-url',
		title: 'about:srcdoc and about:blank documents inherit the base URL of the page, including its <base> element',
		spec: `${HTML}urls-and-fetching.html#fallback-base-url`,
		html: `<!doctype html>
<html>
	<head>
		<base href="assets/" />
	</head>
	<body>
		<script>
			const frame = document.createElement('iframe');
			document.body.append(frame);
			log(new URL(frame.contentDocument.baseURI).pathname);
		</script>
		<iframe srcdoc="<script src='script.js'></script>"></iframe>
	</body>
</html>`,
		files: {
			'script.js': { body: `log('script.js');`, delay: 300 },
			'assets/script.js': { body: `log('assets/script.js');`, delay: 300 },
		},
		expected: ['/script-execution/iframe-srcdoc-base-url/assets/', 'child:assets/script.js'],
	},
	{
		id: 'iframe-parent-is-page',
		title: "In a same-origin iframe, parent and top are the page's window, with its globals and document",
		spec: `${HTML}nav-history-apis.html#dom-parent`,
		html: `<!doctype html>
<html>
	<head>
		<title>page title</title>
		<script>
			window.callback = (...values) => log('called with', ...values);
		</script>
	</head>
	<body>
		<iframe
			srcdoc="<script>
				log(typeof parent.callback, typeof top.callback, parent.document.title);
				parent.callback(parent === top);
			</script>"
		></iframe>
	</body>
</html>`,
		expected: ['child:function function page title', 'called with true'],
	},
	{
		id: 'page-is-not-framed',
		title: 'A top-level page is its own parent and top, and has no frameElement',
		spec: `${HTML}nav-history-apis.html#dom-top`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			log('parent', parent === window);
			log('top', top === self);
			log('frameElement', frameElement);
		</script>
	</body>
</html>`,
		expected: ['parent true', 'top true', 'frameElement null'],
	},
	{
		id: 'iframe-window-properties',
		title: 'The iframes of a page are indexed and named properties of its window',
		spec: `${HTML}nav-history-apis.html#accessing-other-browsing-contexts`,
		html: `<!doctype html>
<html>
	<body>
		<iframe name="nested" srcdoc="<p>nested</p>"></iframe>
		<script>
			const { contentWindow } = document.querySelector('iframe');
			log('length', length);
			log('index', window[0] === contentWindow, frames[0] === contentWindow);
			log('name', window.nested === contentWindow, frames.nested === contentWindow);
			log('global', typeof nested);
		</script>
	</body>
</html>`,
		expected: ['length 1', 'index true true', 'name true true', 'global object'],
	},
	{
		id: 'window-open-targets-iframe',
		title: 'window.open() with the name of an iframe navigates that iframe',
		spec: `${HTML}document-sequences.html#the-rules-for-choosing-a-navigable`,
		html: `<!doctype html>
<html>
	<body>
		<iframe name="nested" srcdoc="<p>nested</p>"></iframe>
		<script>
			window.addEventListener('load', () => {
				const html = '<script>log("loaded in", window.name)<\\/script>';
				const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
				const opened = window.open(url, 'nested');
				log(opened === document.querySelector('iframe').contentWindow);
				if (opened !== document.querySelector('iframe').contentWindow) opened?.close();
			});
		</script>
	</body>
</html>`,
		expected: ['true', 'child:loaded in nested'],
	},
	{
		id: 'iframe-postmessage-to-parent',
		title: "A message that an iframe posts to its parent reaches the page's listeners and window.onmessage",
		spec: `${HTML}web-messaging.html#window-post-message-steps`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			const isFromFrame = ({ source }) => source === document.querySelector('iframe').contentWindow;
			window.addEventListener('message', (event) => log('listener', event.data, isFromFrame(event)));
			window.onmessage = (event) => log('onmessage', event.data, isFromFrame(event));
		</script>
	</head>
	<body>
		<iframe srcdoc="<script>setTimeout(() => parent.postMessage('hello', '*'), 300)</script>"></iframe>
	</body>
</html>`,
		expected: ['listener hello true', 'onmessage hello true'],
	},
	{
		id: 'iframe-postmessage-while-parsing',
		title: 'A listener gets the messages of an iframe that comes after it in the HTML, however early they are sent',
		spec: `${HTML}web-messaging.html#window-post-message-steps`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('message', ({ data }) => log(data));
		</script>
	</head>
	<body>
		<iframe srcdoc="<script>parent.postMessage('early message', '*')</script>"></iframe>
	</body>
</html>`,
		expected: ['early message'],
	},
	{
		id: 'iframe-postmessage-reply-to-source',
		title: 'An iframe can reply to a message of the page through event.source, which is its parent',
		spec: `${HTML}web-messaging.html#window-post-message-steps`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('message', ({ data }) => log('page got', data));
		</script>
	</head>
	<body>
		<iframe
			srcdoc="<script>
				onmessage = ({ data, source }) => {
					log('got', data, source === parent);
					source.postMessage('reply', '*');
				};
			</script>"
		></iframe>
		<script>
			const ask = () => document.querySelector('iframe').contentWindow.postMessage('question', '*');
			window.addEventListener('load', () => setTimeout(ask, 300));
		</script>
	</body>
</html>`,
		expected: ['child:got question true', 'page got reply'],
	},
	{
		id: 'iframe-postmessage-once-listener',
		title: 'A message listener with once: true runs once, whether the page or an iframe sends the first message',
		spec: 'https://dom.spec.whatwg.org/#dom-addeventlisteneroptions-once',
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('message', ({ data }) => log('once', data), { once: true });
			window.addEventListener('message', ({ data }) => log('every time', data));
			window.postMessage('from the page', '*');
		</script>
	</head>
	<body>
		<iframe srcdoc="<script>setTimeout(() => parent.postMessage('from the iframe', '*'), 300)</script>"></iframe>
	</body>
</html>`,
		expected: ['once from the page', 'every time from the page', 'every time from the iframe'],
	},
	{
		id: 'storage-event-other-documents',
		title: 'A storage event tells a page what other documents of its origin stored, and not what it stored itself',
		spec: `${HTML}webstorage.html#send-a-storage-notification`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('storage', (event) => {
				log('listener', event.key, event.newValue, event.storageArea === localStorage);
			});
			window.onstorage = (event) => log('onstorage', event.key);
			localStorage.setItem('stored by the page', '1');
		</script>
	</head>
	<body>
		<iframe srcdoc="<script>setTimeout(() => localStorage.setItem('stored by the iframe', '2'), 300)</script>"></iframe>
	</body>
</html>`,
		expected: ['listener stored by the iframe 2 true', 'onstorage stored by the iframe'],
	},
	{
		id: 'iframe-blank-script-insertion',
		title: 'Scripts inserted into an about:blank iframe run in the window of the iframe',
		spec: `${HTML}document-sequences.html#create-a-new-child-navigable`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			const frame = document.createElement('iframe');
			document.body.append(frame);
			const { contentWindow, contentDocument } = frame;

			const inline = document.createElement('script');
			inline.text = 'var fromInline = window !== parent;';
			contentDocument.body.append(inline);
			log('inline', contentWindow.fromInline, typeof window.fromInline);

			contentWindow.eval('var fromEval = window !== parent;');
			log('eval', contentWindow.fromEval, typeof window.fromEval);

			const external = contentDocument.createElement('script');
			external.src = 'external.js';
			external.onload = () => log('external', contentWindow.fromExternal, typeof window.fromExternal);
			contentDocument.body.append(external);
			log('end');
		</script>
	</body>
</html>`,
		files: { 'external.js': `var fromExternal = window !== parent;` },
		expected: ['inline true undefined', 'eval true undefined', 'end', 'external true undefined'],
	},
	{
		id: 'iframe-document-write-scripts',
		title: 'Scripts written into an iframe run in its window, in document order',
		spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
		html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<script>
			window.callback = (...values) => log(...values);
			const { contentDocument } = document.querySelector('iframe');
			contentDocument.open();
			contentDocument.write(\`
				<script>var order = ['first']<\\/script>
				<script src="external.js"><\\/script>
				<script>
					order.push('last');
					log(order, window !== parent, location.pathname);
				<\\/script>
			\`);
			contentDocument.close();
			log('end');
		</script>
	</body>
</html>`,
		files: { 'external.js': { body: `order.push('external');`, delay: 100 } },
		expected: ['end', 'child:first,external,last true /script-execution/iframe-document-write-scripts/'],
	},
	{
		id: 'iframe-javascript-url-result',
		title: "A javascript: URL in an iframe's src runs in the iframe, and a string result becomes its document",
		spec: `${HTML}browsing-the-web.html#evaluate-a-javascript:-url`,
		html: `<!doctype html>
<html>
	<body>
		<iframe src="javascript:'<script>log(window !== parent, document.URL)</script>'"></iframe>
	</body>
</html>`,
		expected: ['child:true about:blank'],
	},
	{
		id: 'iframe-javascript-url-calls-parent',
		title: "A javascript: URL in an iframe's src can call the page's functions through parent",
		spec: `${HTML}browsing-the-web.html#evaluate-a-javascript:-url`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.callback = (text) => log(text);
		</script>
	</head>
	<body>
		<iframe src="javascript:void parent.callback('called')"></iframe>
	</body>
</html>`,
		expected: ['called'],
	},
	{
		id: 'iframe-blob-and-data-url',
		title: "An iframe with a blob: URL has the page's origin, and one with a data: URL an opaque origin",
		spec: `${HTML}document-sequences.html#determining-the-origin`,
		html: `<!doctype html>
<html>
	<head>
		<script>
			window.addEventListener('message', ({ data }) => log(data.replace(location.origin, 'same origin')));
		</script>
	</head>
	<body>
		<script>
			const html = '<script>parent.postMessage(location.protocol + " " + origin, "*")<\\/script>';
			const blobFrame = document.createElement('iframe');
			blobFrame.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
			const dataFrame = document.createElement('iframe');
			dataFrame.src = 'data:text/html,' + encodeURIComponent(html);
			document.body.append(blobFrame, dataFrame);
		</script>
	</body>
</html>`,
		expected: [['blob: same origin', 'data: null']],
	},
	{
		id: 'iframe-delays-window-load',
		title: "The page's load event waits for its iframes",
		spec: `${HTML}iframe-embed-object.html#potentially-delays-the-load-event`,
		html: `<!doctype html>
<html>
	<body>
		<iframe src="{{cross-origin}}/script-execution/iframe-delays-window-load/slow.html"></iframe>
		<script>
			document.querySelector('iframe').addEventListener('load', () => log('iframe'));
			window.addEventListener('load', () => log('window'));
		</script>
	</body>
</html>`,
		files: { 'slow.html': { body: `<!doctype html><p>slow</p>`, delay: 300 } },
		expected: ['iframe', 'window'],
	},
	{
		id: 'iframe-blank-and-window-load',
		title: "The page's load event doesn't wait for iframes that show no document of a server",
		spec: `${HTML}iframe-embed-object.html#process-the-iframe-attributes`,
		html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<iframe src=""></iframe>
		<iframe src="about:blank"></iframe>
		<iframe src="about:blank#hash"></iframe>
		<iframe src="javascript:void 0"></iframe>
		<iframe src="javascript:'text'"></iframe>
		<script>
			window.addEventListener('load', () => log('window', document.readyState));
		</script>
	</body>
</html>`,
		expected: ['window complete'],
	},
	{
		id: 'iframe-without-response-and-window-load',
		title: "The page's load event is fired although an iframe gets no document",
		spec: `${HTML}browsing-the-web.html#create-navigation-params-by-fetching`,
		html: `<!doctype html>
<html>
	<body>
		<iframe src="no-content.html"></iframe>
		<iframe src="mailto:someone@example.com"></iframe>
		<script>
			window.addEventListener('load', () => log('window'));
		</script>
	</body>
</html>`,
		files: { 'no-content.html': { body: '', status: 204 } },
		// in a fragment, it's only possible to wait for a while
		nestedIframeLoadTimeout: 1000,
		expected: ['window'],
	},
	{
		id: 'object-delays-window-load',
		title: "The page's load event waits for the documents of its object and embed elements",
		spec: `${HTML}iframe-embed-object.html#potentially-delays-the-load-event`,
		html: `<!doctype html>
<html>
	<body>
		<object data="{{cross-origin}}/script-execution/object-delays-window-load/slow.svg"></object>
		<embed src="{{cross-origin}}/script-execution/object-delays-window-load/slower.svg" />
		<script>
			document.querySelector('object').addEventListener('load', () => log('object'));
			document.querySelector('embed').addEventListener('load', () => log('embed'));
			window.addEventListener('load', () => log('window'));
		</script>
	</body>
</html>`,
		files: {
			'slow.svg': { body: `<svg xmlns="http://www.w3.org/2000/svg"/>`, delay: 300 },
			'slower.svg': { body: `<svg xmlns="http://www.w3.org/2000/svg"/>`, delay: 500 },
		},
		expected: ['object', 'embed', 'window'],
	},
	{
		id: 'iframe-load-listener-in-next-script',
		title: "A script after an iframe can listen for the iframe's load event before it fires",
		spec: `${HTML}iframe-embed-object.html#iframe-load-event-steps`,
		html: `<!doctype html>
<html>
	<body>
		<iframe src="{{cross-origin}}/script-execution/iframe-load-listener-in-next-script/child.html"></iframe>
		<script>
			document.querySelector('iframe').onload = () => log('loaded');
		</script>
	</body>
</html>`,
		files: { 'child.html': `<!doctype html><p>child</p>` },
		expected: ['loaded'],
	},
	{
		id: 'iframe-in-html-loads-once',
		title: 'An iframe in the HTML loads its document once',
		spec: `${HTML}iframe-embed-object.html#process-the-iframe-attributes`,
		html: `<!doctype html>
<html>
	<body>
		<iframe srcdoc="<script>log('loaded')</script>"></iframe>
	</body>
</html>`,
		expected: ['child:loaded'],
	},
	{
		id: 'popup-document-write',
		title: "Scripts written into a popup run there, and call the page's functions through opener",
		spec: `${HTML}nav-history-apis.html#window-open-steps`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			window.callback = (...values) => log('called with', ...values);
			const popup = window.open('');
			log('opener', popup.opener === window);
			popup.document.write('<script>opener.callback(window !== opener, typeof opener.callback)<\\/script>');
			popup.document.close();
			popup.close();
		</script>
	</body>
</html>`,
		expected: ['opener true', 'called with true function'],
	},
	{
		id: 'popup-postmessage-to-opener',
		title: 'A popup of another origin can post a message to the page through opener',
		spec: `${HTML}web-messaging.html#window-post-message-steps`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('message', ({ data }) => {
				log(data);
				popup.close();
			});
			const popup = window.open('{{cross-origin}}/script-execution/popup-postmessage-to-opener/popup.html');
		</script>
	</body>
</html>`,
		files: { 'popup.html': `<!doctype html><script>opener.postMessage('message from the popup', '*');</script>` },
		expected: ['message from the popup'],
	},
	{
		id: 'popup-of-same-site',
		title: 'A popup with a page of the same site can use the globals of its opener, and the opener those of the popup',
		spec: `${HTML}nav-history-apis.html#window-open-steps`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			if (location.search === '?popup') {
				window.popupGlobal = 'global of the popup';
				window.opener?.popupReady();
			} else {
				const popup = window.open('?popup');
				window.popupReady = () => {
					log(popup.popupGlobal);
					popup.close();
				};
			}
		</script>
	</body>
</html>`,
		expected: ['global of the popup'],
	},
	...['_self', '_parent', '_top'].map((target): ScriptCase => ({
		id: `window-open-${target.slice(1)}`,
		title: `window.open() with the target ${target} navigates a top-level page itself`,
		spec: `${HTML}document-sequences.html#the-rules-for-choosing-a-navigable`,
		html: `<!doctype html>
<html>
	<body>
		<script>
			if (location.search === '?next') {
				log('navigated');
			} else {
				window.addEventListener('load', () => {
					log('before');
					window.open('?next', '${target}');
				});
			}
		</script>
	</body>
</html>`,
		settle: 600,
		// the log starts again with each page
		expected: ['navigated'],
	})),
	{
		id: 'object-html-document',
		title: 'An object element runs the scripts of its HTML or SVG document in a nested window',
		spec: `${HTML}iframe-embed-object.html#the-object-element`,
		html: `<!doctype html>
<html>
	<body>
		<object data="child.html" type="text/html"></object>
		<object data="child.svg" type="image/svg+xml"></object>
		<script>
			for (const object of document.querySelectorAll('object')) {
				object.addEventListener('load', () => log('load', object.contentDocument.title));
			}
		</script>
	</body>
</html>`,
		files: {
			'child.html': {
				body: `<!doctype html><title>html</title><script>log(document.title, window !== parent);</script>`,
				delay: 300,
			},
			'child.svg': {
				body: `<svg xmlns="http://www.w3.org/2000/svg">
					<title>svg</title>
					<script>log(document.title, window !== parent);</script>
				</svg>`,
				delay: 500,
			},
		},
		expected: ['child:html true', 'load html', 'child:svg true', 'load svg'],
	},
	{
		id: 'object-error-event',
		title: "An object element fires error and shows its fallback content when its document can't be loaded",
		spec: `${HTML}iframe-embed-object.html#the-object-element`,
		html: `<!doctype html>
<html>
	<body>
		<object data="not-found.html" type="text/html">
			<p id="fallback">fallback</p>
		</object>
		<script>
			const object = document.querySelector('object');
			object.addEventListener('load', () => log('load'));
			object.addEventListener('error', () => log('error'));
			window.addEventListener('load', () => {
				setTimeout(() => log('fallback visible', document.getElementById('fallback').offsetHeight > 0), 600);
			});
		</script>
	</body>
</html>`,
		files: { 'not-found.html': { body: '<p>not found</p>', status: 404, delay: 300 } },
		expected: ['error', 'fallback visible true'],
		// WebKit shows the fallback content, but fires no event for an HTTP error
		native: { webkit: ['fallback visible true'] },
	},
	{
		id: 'embed-document',
		title: 'An embed element runs the scripts of its HTML or SVG document in a nested window',
		spec: `${HTML}iframe-embed-object.html#the-embed-element`,
		html: `<!doctype html>
<html>
	<body>
		<embed src="child.html" type="text/html" />
		<embed src="child.svg" type="image/svg+xml" />
		<script>
			const svg = document.querySelector('embed[src="child.svg"]');
			svg.addEventListener('load', () => log(svg.getSVGDocument().documentElement.id));
		</script>
	</body>
</html>`,
		files: {
			'child.html': `<!doctype html><script>log('html', window !== parent);</script>`,
			'child.svg': {
				body: `<svg xmlns="http://www.w3.org/2000/svg">
					<script>
						document.documentElement.id = 'set-by-svg-script';
						log('svg', window !== parent);
					</script>
				</svg>`,
				delay: 300,
			},
		},
		expected: ['child:html true', 'child:svg true', 'set-by-svg-script'],
	},
	{
		id: 'frameset-page',
		title: 'The frames of a frameset load their pages and run their scripts',
		spec: `${HTML}iframe-embed-object.html#shared-attribute-processing-steps-for-iframe-and-frame-elements`,
		html: `<!doctype html>
<html>
	<head>
		<title>frameset</title>
	</head>
	<frameset cols="50%,50%">
		<frame src="a.html" />
		<frame src="b.html" />
	</frameset>
</html>`,
		files: {
			'a.html': `<!doctype html><script>log('a', frameElement.localName);</script>`,
			'b.html': { body: `<!doctype html><script>log('b', frameElement.localName);</script>`, delay: 150 },
		},
		expected: ['child:a frame', 'child:b frame'],
	},
];

export const workersWasmFrames: CaseGroup = {
	group: 'Workers, worklets, WebAssembly, non-JavaScript modules and nested documents',
	cases: [...workers, ...webAssembly, ...modules, ...nestedDocuments],
	untested: [
		{
			id: 'wasm-module-script',
			title: 'A WebAssembly module script imports JavaScript modules, and runs its start function in document order',
			spec: `${HTML}webappapis.html#creating-a-webassembly-module-script`,
			reason: 'Chromium 159, Firefox 159 and WebKit 27.2 reject the application/wasm content type for modules.',
			prediction: "Works: the fragment's realm loads it like any other module.",
		},
		{
			id: 'wasm-source-phase-import',
			title: 'A source phase import gives a WebAssembly.Module that has not been instantiated',
			spec: `${WASM_ESM}#webassembly-module-record`,
			reason:
				'A syntax error in Chromium 159 and WebKit 27.2. Firefox 159 parses it, but rejects the application/wasm type.',
			prediction: "Works: the fragment's realm loads it like any other module.",
		},
		{
			id: 'paint-worklet',
			title: 'CSS.paintWorklet.addModule() registers paint() images for the elements of the page',
			spec: `${HOUDINI}css-paint-api-1/#dom-css-paintworklet`,
			reason: 'Chromium only, and the result shows only in the pixels: a paint worklet has no way to call back.',
			prediction:
				"Doesn't work: it runs, but paints nothing, because it registers with the document of the iframe, and not the one with the elements.",
		},
		{
			id: 'layout-worklet',
			title: 'CSS.layoutWorklet.addModule() registers display: layout() for the elements of the page',
			spec: `${HOUDINI}css-layout-api-1/#dom-css-layoutworklet`,
			reason: 'No browser supports it by default.',
			prediction: "Doesn't work: it registers with the document of the iframe, and not the one with the elements.",
		},
		{
			id: 'animation-worklet',
			title: 'CSS.animationWorklet.addModule() registers animators for the elements of the page',
			spec: `${HOUDINI}css-animation-worklet-1/#dom-css-animationworklet`,
			reason: 'No browser supports it by default.',
			prediction: 'Unknown.',
		},
		{
			id: 'shared-storage-worklet',
			title: 'sharedStorage.worklet.addModule() runs a module in a shared storage worklet',
			spec: 'https://wicg.github.io/shared-storage/#dom-sharedstorage-worklet',
			reason: 'Not available in Chromium 159, Firefox 159 and WebKit 27.2.',
			prediction: 'Unknown.',
		},
		{
			id: 'document-picture-in-picture',
			title: 'Scripts added to a document picture-in-picture window run there',
			spec: 'https://wicg.github.io/document-picture-in-picture/#dom-documentpictureinpicture-requestwindow',
			reason: 'requestWindow() needs a user gesture and a visible browser window.',
			prediction: "Doesn't work: the API is only available to a top-level page, and the fragment's realm is an iframe.",
		},
		{
			id: 'worker-terminated-with-its-fragment',
			title: 'The workers of a page stop when the page goes away',
			spec: `${HTML}workers.html#the-worker's-lifetime`,
			reason:
				'Has no standalone equivalent within one page: it takes removing <web-fragment> from the app shell. The matrix covers workers of a nested iframe instead.',
			prediction: 'Works: removing the fragment destroys its realm, which owns the workers.',
		},
		{
			id: 'iframe-moved-with-its-fragment',
			title: 'An iframe in the HTML loads once, also when the pierced fragment moves into a late <web-fragment>',
			spec: `${HTML}iframe-embed-object.html#process-the-iframe-attributes`,
			reason: 'The app shell of the matrix has <web-fragment> in its HTML, so that pierced fragments never move.',
			prediction:
				'Differs in browsers without `moveBefore()` (WebKit 27.2): they reload an iframe that moves, so it loads twice.',
		},
	],
};
