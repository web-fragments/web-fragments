import type { CaseGroup } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';

/** What popular libraries, build tools and third-party services do, without the libraries themselves. */
export const popularCode: CaseGroup = {
	group: 'What popular libraries, build tools and services do',
	cases: [
		{
			id: 'popular-tag-manager',
			title: 'A tag manager inserts its script before the first script, and runs the scripts of its tags',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			(function (window, document, tag, layer) {
				window[layer] = window[layer] || [];
				window[layer].push({ event: 'start' });
				const first = document.getElementsByTagName(tag)[0];
				const script = document.createElement(tag);
				script.async = true;
				script.src = 'tags.js?id=1';
				first.parentNode.insertBefore(script, first);
			})(window, document, 'script', 'dataLayer');
		</script>
	</head>
	<body>
		<script>
			dataLayer.push({ event: 'page' });
		</script>
	</body>
</html>`,
			files: {
				'tags.js': {
					delay: 50,
					body: `log(document.currentScript.src.split('/').pop(), dataLayer.map(({ event }) => event).join());
const tags = document.createElement('div');
tags.innerHTML = '<script type="text/tag">log("inline tag", typeof dataLayer)</script><script type="text/tag" src="tag.js"></script>';
for (const { src, text } of tags.querySelectorAll('script')) {
	const script = document.createElement('script');
	script.async = false;
	if (src) script.src = src;
	else script.text = text;
	document.body.insertBefore(script, null);
}`,
				},
				'tag.js': `log('external tag')`,
			},
			expected: ['tags.js?id=1 start,page', 'inline tag object', 'external tag'],
		},
		{
			id: 'popular-command-queue',
			title: 'The stub of an analytics service queues calls until its script has loaded',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			!(function (window, document) {
				const stub = (window.track = function () {
					stub.callMethod ? stub.callMethod.apply(stub, arguments) : stub.queue.push(arguments);
				});
				stub.queue = [];
				const script = document.createElement('script');
				script.async = true;
				script.src = 'track.js';
				const first = document.getElementsByTagName('script')[0];
				first.parentNode.insertBefore(script, first);
			})(window, document);
			track('one');
		</script>
	</head>
	<body>
		<script>
			track('two');
			window.addEventListener('load', () => track('three'));
		</script>
	</body>
</html>`,
			files: {
				'track.js': `track.callMethod = (...args) => log(...args);
while (track.queue.length) track.callMethod.apply(track, track.queue.shift());`,
			},
			expected: ['one', 'two', 'three'],
		},
		{
			id: 'popular-jsonp',
			title: 'JSONP calls a global function, and the script removes itself after it loaded',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<head></head>
	<body>
		<script>
			window.callback = (data) => log('data', data.value);
			const script = document.createElement('script');
			script.src = 'data.js?callback=callback';
			script.onload = () => {
				script.remove();
				delete window.callback;
				log('load', document.scripts.length);
			};
			document.getElementsByTagName('head')[0].appendChild(script);
		</script>
	</body>
</html>`,
			files: { 'data.js': `callback({ value: 1 })` },
			expected: ['data 1', 'load 1'],
		},
		{
			id: 'popular-cookie-consent',
			title: 'A cookie consent tool blocks scripts as they are inserted, and runs the ones that the user accepts later',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			new MutationObserver((records) => {
				for (const { addedNodes } of records) {
					for (const node of addedNodes) {
						if (node.localName !== 'script' || !node.src.includes('tracker')) continue;
						node.type = 'text/blocked';
						log('blocked');
					}
				}
			}).observe(document.documentElement, { childList: true, subtree: true });
		</script>
	</head>
	<body>
		<script src="ok.js"></script>
		<script src="tracker.js"></script>
		<script type="text/plain" data-category="ads">
			log('accepted inline');
		</script>
		<script type="text/plain" data-category="ads" data-src="accepted.js"></script>
		<script>
			window.addEventListener('load', () => {
				for (const blocked of document.querySelectorAll('script[data-category]')) {
					const script = document.createElement('script');
					script.textContent = blocked.innerHTML;
					if (blocked.dataset.src) script.src = blocked.dataset.src;
					blocked.replaceWith(script);
				}
			});
		</script>
	</body>
</html>`,
			files: {
				'ok.js': `log('ok')`,
				'tracker.js': `log('never')`,
				'accepted.js': `log('accepted external')`,
			},
			expected: ['ok', 'blocked', 'accepted inline', 'accepted external'],
		},
		{
			id: 'popular-chunk-loader',
			title: 'A bundler finds the URL of its chunks with document.currentScript, and loads them with script elements',
			spec: `${HTML}dom.html#dom-document-currentscript`,
			html: `<!doctype html>
<html>
	<head>
		<script defer src="assets/runtime.js"></script>
		<script defer src="assets/main.js"></script>
	</head>
	<body></body>
</html>`,
			files: {
				'assets/runtime.js': `const { src, tagName } = document.currentScript;
window.loadChunk = (name) =>
	new Promise((resolve, reject) => {
		const script = document.createElement('script');
		script.charset = 'utf-8';
		script.src = new URL(name, src).href;
		script.onload = resolve;
		script.onerror = ({ type, target }) => reject(new Error(type + ' ' + target.src.split('/').pop()));
		document.head.appendChild(script);
	});
log('runtime', tagName, src === new URL('assets/runtime.js', location).href);`,
				'assets/main.js': `log('main');
loadChunk('lazy.js')
	.then(() => log('loaded'))
	.then(() => loadChunk('missing.js'))
	.catch(({ message }) => log(message));`,
				'assets/lazy.js': `log('lazy')`,
			},
			expected: ['runtime SCRIPT true', 'main', 'lazy', 'loaded', 'error missing.js'],
		},
		{
			id: 'popular-legacy-build',
			title: 'A page with a modern and a legacy build runs only the modern one',
			spec: `${HTML}scripting.html#attr-script-nomodule`,
			html: `<!doctype html>
<html>
	<head>
		<link rel="modulepreload" crossorigin href="vendor.js" />
		<script type="module">
			import.meta.url;
			import('_').catch(() => 1);
			(async function* () {})().next();
			window.isModernBrowser = true;
		</script>
		<script type="module" crossorigin src="index.js"></script>
	</head>
	<body>
		<script nomodule src="legacy.js"></script>
		<script nomodule id="legacy" data-src="legacy.js">
			log('never', document.getElementById('legacy').dataset.src);
		</script>
		<script type="module">
			log(window.isModernBrowser ? 'modern' : 'legacy');
		</script>
	</body>
</html>`,
			files: {
				'index.js': `import { name } from './vendor.js';
log('index', name);
const { default: lazy } = await import('./lazy.js');
log(lazy);`,
				'vendor.js': `export const name = 'vendor';`,
				'lazy.js': `export default 'lazy ' + new URL('asset', import.meta.url).pathname.split('/').pop();`,
				'legacy.js': `log('never')`,
			},
			expected: ['index vendor', 'modern', 'lazy asset'],
		},
		{
			id: 'popular-script-in-its-root',
			title: 'An app starts from an inline script that finds its root with document.currentScript.parentElement',
			spec: `${HTML}dom.html#dom-document-currentscript`,
			html: `<!doctype html>
<html>
	<body>
		<div id="app">
			<p>server-rendered</p>
			<script>
				{
					const element = document.currentScript.parentElement;
					Promise.all([import('./start.js'), import('./app.js')]).then(([{ start }, app]) => start(app, element));
				}
			</script>
		</div>
	</body>
</html>`,
			files: {
				'start.js': `export const start = ({ name }, { id, firstElementChild }) => log(name, id, firstElementChild.textContent);`,
				'app.js': `export const name = 'app';`,
			},
			expected: ['app app server-rendered'],
		},
		{
			id: 'popular-streamed-data',
			title:
				'A framework streams its data in inline scripts, which an async script picks up before and after it loaded',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
<html>
	<head>
		<script async src="main.js"></script>
	</head>
	<body>
		<script>(self.data ??= []).push('one');</script>
		<!--flush-->
		<script>self.data.push('two');</script>
		<!--flush--><!--flush--><!--flush-->
		<script>self.data.push('three');</script>
	</body>
</html>`,
			files: {
				'main.js': {
					delay: 80,
					body: `const received = [...(self.data ??= [])];
self.data.push = (item) => received.push(item);
window.addEventListener('load', () => log(received.join()));`,
				},
			},
			expected: ['one,two,three'],
		},
		{
			id: 'popular-streamed-content',
			title: 'A framework streams content out of order, and an inline script moves it to its place',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
<html>
	<body>
		<main>
			<!--$?--><template id="B:0"></template><i>loading</i><!--/$-->
		</main>
		<script>
			window.app = document.querySelector('main');
		</script>
		<!--flush-->
		<div hidden id="S:0"><button id="late">content</button></div>
		<script>
			window.move = (from, to) => {
				const content = document.getElementById(from);
				content.parentNode.removeChild(content);
				const boundary = document.getElementById(to);
				const start = boundary.previousSibling;
				while (start.nextSibling.data !== '/$') start.nextSibling.remove();
				while (content.firstChild) start.parentNode.insertBefore(content.firstChild, start.nextSibling);
				start.data = '$';
			};
			move('S:0', 'B:0');
			log(app.textContent.trim(), app.innerHTML.trim());
		</script>
	</body>
</html>`,
			expected: ['content <!--$--><button id="late">content</button><!--/$-->'],
		},
		{
			id: 'popular-island',
			title: 'A custom element loads the code of an island once it is connected and its content is parsed',
			spec: `${HTML}custom-elements.html#concept-upgrade-an-element`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			customElements.define(
				'x-island',
				class extends HTMLElement {
					async connectedCallback() {
						if (document.readyState === 'loading') {
							await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve));
						}
						const { default: hydrate } = await import(new URL(this.getAttribute('src'), document.baseURI));
						hydrate(this);
					}
				},
			);
		</script>
	</head>
	<body>
		<x-island src="island.js"><p>content</p></x-island>
	</body>
</html>`,
			files: { 'island.js': `export default (element) => log(element.localName, element.textContent);` },
			expected: ['x-island content'],
		},
		{
			id: 'popular-library-inserts-html',
			title: 'A library runs the scripts in the HTML that it inserts, if document.contains() them',
			spec: 'https://dom.spec.whatwg.org/#dom-node-contains',
			html: `<!doctype html>
<html>
	<body>
		<div id="target"></div>
		<script>
			// what jQuery does in html(), append() and similar methods
			const target = document.getElementById('target');
			target.innerHTML = '<p id="p"></p><script>log(document.getElementById("p").localName)<\\/script>';
			for (const { text } of [...target.querySelectorAll('script')].filter((script) => document.contains(script))) {
				const script = document.createElement('script');
				script.text = text;
				document.head.appendChild(script).parentNode.removeChild(script);
			}
			log(document.contains(document), document.contains(null), document.contains(document.createElement('p')));
			log(document.contains(document.doctype));
		</script>
	</body>
</html>`,
			expected: ['p', 'true false false', 'true'],
		},
	],
};
