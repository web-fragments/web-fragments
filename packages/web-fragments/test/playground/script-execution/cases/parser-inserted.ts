import type { CaseGroup } from '../types';

// cspell:ignore afterscriptexecute beforescriptexecute globaldeclarationinstantiation incdata inhead intable noasync
// cspell:ignore noembed shadowrootmode webappapis

const HTML = 'https://html.spec.whatwg.org/multipage/';
const ECMASCRIPT = 'https://tc39.es/ecma262/';

/** URLs that the browser prefetched for a page. The page gives each URL a unique query, and then asks for `prefetched.txt`. */
const prefetched = new Set<string>();
const speculationFiles: CaseGroup['cases'][number]['files'] = {
	'next.html': ({ url }) => {
		prefetched.add(url.search);
		return { body: '<!doctype html><title>next page</title>' };
	},
	'prefetched.txt': ({ url }) => ({
		body: prefetched.has(url.search) ? 'prefetched' : 'not prefetched',
		headers: { 'cache-control': 'no-store' },
	}),
	'was-prefetched.js': `
		async function wasPrefetched(query, timeout) {
			for (const end = performance.now() + timeout; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
				const answer = await (await fetch('prefetched.txt' + query)).text();
				if (answer === 'prefetched' || performance.now() > end) return answer;
			}
		}`,
};

/** the text as windows-1252 bytes, for characters up to U+00FF */
const windows1252 = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));

export const parserInserted: CaseGroup = {
	group: 'Scripts in the HTML',
	cases: [
		// ---- classic scripts ----
		{
			id: 'parser-classic-inline',
			title: 'Inline classic scripts run in document order and share the global scope',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var greeting = 'hello';
							log(window.greeting, this === window);
						</script>
						<script>
							log(typeof greeting);
						</script>
					</body>
				</html>`,
			expected: ['hello true', 'string'],
		},
		{
			id: 'parser-inline-no-load-event',
			title: 'Inline scripts, classic or module, fire no load event',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('load', (event) => log('load event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script id="classic">
							log('classic');
						</script>
						<script id="module" type="module">
							log('module');
						</script>
					</body>
				</html>`,
			expected: ['classic', 'module'],
		},
		{
			id: 'parser-dom-visibility',
			title: 'An inline script sees only the markup before it, and is the last node of the document so far',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="before"></p>
						<script>
							log('before:', !!document.getElementById('before'));
							log('after:', !!document.getElementById('after'));
							log('last node:', document.currentScript.nextSibling === null);
						</script>
						<p id="after"></p>
					</body>
				</html>`,
			expected: ['before: true', 'after: false', 'last node: true'],
		},
		{
			id: 'parser-dom-visibility-external',
			title: 'A parser-blocking external script sees only the markup before it',
			spec: `${HTML}scripting.html#script-processing-parser-inserted`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="before"></p>
						<script src="a.js"></script>
						<p id="after"></p>
					</body>
				</html>`,
			files: {
				'a.js': {
					body: `
						log('before:', !!document.getElementById('before'));
						log('after:', !!document.getElementById('after'));`,
					delay: 100,
				},
			},
			expected: ['before: true', 'after: false'],
		},
		{
			id: 'last-script-idiom',
			title: "A running script is the last one that getElementsByTagName('script') returns",
			spec: `${HTML}scripting.html#the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="first">
							const scripts = document.getElementsByTagName('script');
							log(scripts[scripts.length - 1].id);
						</script>
						<script id="second"></script>
					</body>
				</html>`,
			expected: ['first'],
		},
		{
			id: 'last-script-idiom-document-scripts',
			title: 'A running script is the last one in document.scripts',
			spec: `${HTML}dom.html#dom-document-scripts`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="first">
							const last = document.scripts[document.scripts.length - 1];
							log(document.scripts.length, last.id, last === document.currentScript);
						</script>
						<script id="second"></script>
					</body>
				</html>`,
			expected: ['1 first true'],
		},
		{
			id: 'microtask-between-parser-scripts',
			title: 'Microtasks queued by a script run before the next script',
			spec: `${HTML}webappapis.html#clean-up-after-running-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							queueMicrotask(() => log('microtask'));
							log('first');
						</script>
						<script>
							log('second');
						</script>
					</body>
				</html>`,
			expected: ['first', 'microtask', 'second'],
		},
		{
			id: 'parser-classic-external',
			title: 'An external script blocks the scripts after it until it has run',
			spec: `${HTML}scripting.html#script-processing-parser-inserted`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('before');
						</script>
						<script src="a.js"></script>
						<script>
							log('after');
						</script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 150 } },
			expected: ['before', 'a', 'after'],
		},
		{
			id: 'parser-external-load-event',
			title: 'The load event of an external script fires right after it ran, before the next script',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('load', (event) => log('load event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script id="a" src="a.js"></script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			files: { 'a.js': `log('a')` },
			expected: ['a', 'load event on a', 'next'],
		},
		{
			id: 'parser-external-network-error',
			title: 'An external script that fails to load fires error, and the scripts after it still run',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
						</script>
					</head>
					<body>
						<!-- nothing listens on port 2 -->
						<script id="unreachable" src="http://localhost:2/a.js"></script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['error event on unreachable', 'next'],
		},
		{
			id: 'external-script-http-error',
			title: "The body of a 404 or 500 response isn't run, even if it's JavaScript",
			spec: `${HTML}webappapis.html#fetch-a-classic-script`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', ({ target }) => target.id && log('error event on', target.id), true);
						</script>
					</head>
					<body>
						<script id="not-found" src="404.js"></script>
						<script id="server-error" src="500.js"></script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			files: {
				'404.js': { body: `log('404 ran')`, status: 404 },
				'500.js': { body: `log('500 ran')`, status: 500 },
			},
			expected: ['error event on not-found', 'error event on server-error', 'next'],
		},
		{
			id: 'external-script-one-error-event',
			title: 'A document gets one error event for a script that fails to load',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', (event) => log('error event on', event.target.localName), true);
						</script>
					</head>
					<body>
						<script src="a.js"></script>
						<script src="404.js"></script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 200 }, '404.js': { body: '', status: 404 } },
			expected: ['a', 'error event on script'],
		},

		{
			id: 'script-error-isolation',
			title: "A script that throws or doesn't parse doesn't stop the scripts after it",
			spec: `${HTML}webappapis.html#run-a-classic-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('before the exception');
							throw new Error('expected by the test');
						</script>
						<script>
							log('never runs, because of the syntax error');
							}{
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['before the exception', 'next'],
		},

		// ---- defer and async ----
		{
			id: 'parser-defer',
			title: 'Defer scripts run in document order after parsing, before DOMContentLoaded',
			spec: `${HTML}scripting.html#script-processing-defer`,
			html: `<!doctype html>
				<html>
					<head>
						<script defer src="a.js"></script>
						<script defer src="b.js"></script>
					</head>
					<body>
						<script>
							log('inline');
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
						<p id="last"></p>
					</body>
				</html>`,
			files: {
				'a.js': { body: `log('a', document.readyState, !!document.getElementById('last'))`, delay: 150 },
				'b.js': `log('b')`,
			},
			expected: ['inline', 'a interactive true', 'b', 'DOMContentLoaded', 'load'],
		},
		// ---- scripts that the browser has loaded already when it's their turn ----
		{
			id: 'loaded-script-microtasks',
			title:
				'The microtasks of an external script that is loaded already run before its load event and the next script',
			spec: `${HTML}webappapis.html#clean-up-after-running-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="slow.js"></script>
						<script src="a.js" onload="log('a load')"></script>
						<script src="b.js" onload="log('b load')"></script>
					</body>
				</html>`,
			files: {
				'slow.js': { body: `log('slow')`, delay: 200 },
				'a.js': `log('a');
Promise.resolve().then(() => log('a microtask'));`,
				'b.js': `log('b');
Promise.resolve().then(() => log('b microtask'));`,
			},
			expected: ['slow', 'a', 'a microtask', 'a load', 'b', 'b microtask', 'b load'],
		},
		{
			id: 'loaded-script-writes',
			title: 'document.write() from an external script that is loaded already inserts right after that script',
			spec: `${HTML}parsing.html#insertion-point`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="slow.js"></script>
						<p>
							A
							<script src="writer.js" onload="document.write('D ')"></script>
							E
						</p>
						<script>
							log(document.querySelector('p').innerText);
						</script>
					</body>
				</html>`,
			files: {
				'slow.js': { body: `log('slow')`, delay: 200 },
				'writer.js': `document.write('B <script>log("inline")</script><script src="written.js"></script>');
log('writer', document.scripts.length);`,
				'written.js': `log('written');
document.write('C ');`,
			},
			expected: ['slow', 'inline', 'writer 4', 'written', 'A B C D E'],
		},
		{
			id: 'script-clears-its-container',
			title: 'A script that clears the element that it is in does not affect the scripts after it',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<div id="outer">
							<script>
								log('one');
								document.getElementById('outer').innerHTML = '';
							</script>
							<div id="inner">
								<script>
									log('two', document.getElementById('outer').textContent.trim());
								</script>
								<script>
									log('three', document.getElementById('inner').parentNode.id);
								</script>
							</div>
						</div>
					</body>
				</html>`,
			expected: ['one', "two log('two', document.getElementById('outer').textContent.trim());", 'three outer'],
		},
		{
			id: 'script-removes-its-container',
			title: 'The scripts after a script that removes the element that they are in do not run',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<div id="outer">
							<script>
								log('one');
								document.getElementById('outer').remove();
							</script>
							<script>
								log('never');
							</script>
							<p><script>log('never');</script></p>
						</div>
						<script>
							log('two', document.scripts.length);
						</script>
					</body>
				</html>`,
			expected: ['one', 'two 1'],
		},
		{
			id: 'script-removes-its-container-with-stylesheet',
			title: 'A stylesheet in an element that a script has removed does not block the scripts after it',
			spec: `${HTML}links.html#link-type-stylesheet`,
			html: `<!doctype html>
<html>
	<body>
		<div id="outer">
			<script>
				log('one');
				document.getElementById('outer').remove();
			</script>
			<link rel="stylesheet" href="style.css" />
			<style>
				@import 'style.css';
			</style>
		</div>
		<script>
			log('two', document.getElementById('outer'));
		</script>
	</body>
</html>`,
			files: { 'style.css': 'p { color: red; }' },
			expected: ['one', 'two null'],
		},
		{
			id: 'loaded-defer-microtasks',
			title: 'Microtasks run between defer scripts that are loaded already',
			spec: `${HTML}webappapis.html#clean-up-after-running-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script defer src="a.js" onload="log('a load')"></script>
						<script defer src="b.js" onload="log('b load')"></script>
						<script src="slow.js"></script>
					</body>
				</html>`,
			files: {
				'slow.js': { body: `log('slow')`, delay: 200 },
				'a.js': `log('a');
Promise.resolve().then(() => log('a microtask'));`,
				'b.js': `log('b');
Promise.resolve().then(() => log('b microtask'));`,
			},
			expected: ['slow', 'a', 'a microtask', 'a load', 'b', 'b microtask', 'b load'],
		},
		{
			id: 'loaded-module-errors',
			title: 'The error of a module that is loaded already is reported before its load event and the next module',
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('error', ({ error }) => log('error ' + error));
						</script>
						<script type="module" src="a.js" onload="log('a load')"></script>
						<script type="module" src="b.js" onload="log('b load')"></script>
						<script src="slow.js"></script>
					</body>
				</html>`,
			files: {
				'slow.js': { body: `log('slow')`, delay: 200 },
				'a.js': `log('a');
throw 1;`,
				'b.js': `log('b');
throw 2;`,
			},
			expected: ['slow', 'a', 'error 1', 'a load', 'b', 'error 2', 'b load'],
		},
		{
			id: 'defer-src-removed',
			title: 'A defer script still runs when its src attribute is removed before it runs',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="deferred" defer src="a.js"></script>
						<script>
							document.getElementById('deferred').removeAttribute('src');
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 150 } },
			expected: ['a', 'DOMContentLoaded', 'load'],
		},
		{
			id: 'defer-src-changed',
			title: 'A defer script loads the URL that it had when it was parsed, even if src changes later',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="deferred" defer src="a.js"></script>
						<script>
							document.getElementById('deferred').src = 'b.js';
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
						</script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 150 }, 'b.js': `log('b')` },
			expected: ['a', 'DOMContentLoaded'],
		},
		{
			id: 'defer-removed-from-dom',
			title: 'A defer script that is removed from the document still runs, in its original position',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="removed" defer src="a.js"></script>
						<script defer src="b.js"></script>
						<script>
							document.getElementById('removed').remove();
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
						</script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 150 }, 'b.js': `log('b')` },
			expected: ['a', 'b', 'DOMContentLoaded'],
		},
		{
			id: 'defer-attributes-changed',
			title: "Changing the defer and async attributes of a parsed defer script doesn't change when it runs",
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script defer src="a.js"></script>
						<script id="changed" defer src="b.js"></script>
						<script>
							const script = document.getElementById('changed');
							script.removeAttribute('defer');
							script.setAttribute('async', '');
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
						</script>
					</body>
				</html>`,
			files: { 'a.js': { body: `log('a')`, delay: 200 }, 'b.js': `log('b')` },
			expected: ['a', 'b', 'DOMContentLoaded'],
		},
		{
			id: 'parser-async',
			title: "Async scripts don't block the parser, and run in the order in which they load",
			spec: `${HTML}scripting.html#attr-script-async`,
			html: `<!doctype html>
				<html>
					<head>
						<script async src="slow.js"></script>
						<script async src="fast.js"></script>
					</head>
					<body>
						<script>
							log('inline');
						</script>
					</body>
				</html>`,
			files: { 'slow.js': { body: `log('slow')`, delay: 400 }, 'fast.js': { body: `log('fast')`, delay: 200 } },
			expected: ['inline', 'fast', 'slow'],
		},
		{
			id: 'parser-async-wins-over-defer',
			title: "A script with both async and defer is async, so it doesn't wait for the defer scripts before it",
			spec: `${HTML}scripting.html#attr-script-async`,
			html: `<!doctype html>
				<html>
					<head>
						<script defer src="defer.js"></script>
						<script async defer src="async.js"></script>
					</head>
					<body></body>
				</html>`,
			files: {
				'async.js': { body: `log('async')`, delay: 100 },
				'defer.js': { body: `log('defer')`, delay: 400 },
			},
			expected: ['async', 'defer'],
		},
		{
			id: 'parser-async-while-parser-blocked',
			title: 'An async script that has loaded runs while the parser waits for another script',
			spec: `${HTML}scripting.html#attr-script-async`,
			html: `<!doctype html>
				<html>
					<head>
						<script async src="async.js"></script>
					</head>
					<body>
						<script src="blocking.js"></script>
					</body>
				</html>`,
			files: {
				'async.js': { body: `log('async', document.readyState)`, delay: 100 },
				'blocking.js': { body: `log('blocking')`, delay: 400 },
			},
			expected: ['async loading', 'blocking'],
			// Firefox holds async scripts back while a script blocks the parser, and WebKit until parsing ends or the first paint
			native: { firefox: ['blocking', 'async interactive'], webkit: ['blocking', 'async interactive'] },
		},

		{
			id: 'async-defer-on-inline',
			title: 'The async and defer attributes have no effect on inline classic scripts',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
				<html>
					<body>
						<script async>
							log('async');
						</script>
						<script defer>
							log('defer');
						</script>
						<script>
							log('plain');
						</script>
					</body>
				</html>`,
			expected: ['async', 'defer', 'plain'],
		},

		// ---- modules ----
		{
			id: 'parser-module',
			title: 'Module scripts and defer scripts run in document order after parsing, before DOMContentLoaded',
			spec: `${HTML}scripting.html#script-processing-module-noasync-parser-inserted`,
			html: `<!doctype html>
				<html>
					<head>
						<script type="module" src="module.js"></script>
						<script defer src="defer.js"></script>
						<script type="module">
							log('inline module');
						</script>
					</head>
					<body>
						<script>
							log('inline');
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
						</script>
					</body>
				</html>`,
			files: { 'module.js': { body: `log('module')`, delay: 150 }, 'defer.js': `log('defer')` },
			expected: ['inline', 'module', 'defer', 'inline module', 'DOMContentLoaded'],
		},
		{
			id: 'parser-module-scope',
			title: 'Module scripts have a scope of their own, no this, and no document.currentScript',
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">
							var local = 1;
							log(typeof window.local, typeof this, document.currentScript);
						</script>
					</body>
				</html>`,
			expected: ['undefined undefined null'],
		},
		{
			id: 'parser-module-top-level-await',
			title: "DOMContentLoaded and load don't wait for the top-level await of a module script",
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
					</head>
					<body>
						<script type="module">
							log('before await');
							await new Promise((resolve) => setTimeout(resolve, 400));
							log('after await');
						</script>
					</body>
				</html>`,
			expected: ['before await', 'DOMContentLoaded', 'load', 'after await'],
		},
		{
			id: 'tla-in-import-of-inline-module',
			title: 'The top-level await of an imported module holds back only the module that imports it',
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
						<script type="module">
							import './dependency.js';
							log('importing module');
						</script>
						<script type="module">
							log('next module');
						</script>
						<script defer src="defer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: {
				'dependency.js': `
					log('dependency starts');
					await new Promise((resolve) => setTimeout(resolve, 400));
					log('dependency ends');`,
				'defer.js': `log('defer')`,
			},
			expected: [
				'dependency starts',
				'next module',
				'defer',
				'DOMContentLoaded',
				'load',
				'dependency ends',
				'importing module',
			],
		},
		{
			id: 'tla-in-import-waits-for-load',
			title: 'A module that an inline module imports can await the load event of the window',
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">
							import './dependency.js';
							log('importing module');
						</script>
						<script type="module">
							log('next module');
						</script>
					</body>
				</html>`,
			files: {
				'dependency.js': `
					log('waiting for load');
					await new Promise((resolve) => window.addEventListener('load', resolve));
					log('loaded');`,
			},
			expected: ['waiting for load', 'next module', 'loaded', 'importing module'],
		},
		{
			id: 'parser-module-async',
			title:
				'An async inline module runs as soon as its imports have loaded, without waiting for the defer scripts before it',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
				<html>
					<head>
						<script defer src="defer.js"></script>
						<script type="module" async>
							import './dependency.js';
							log('async module');
						</script>
					</head>
					<body></body>
				</html>`,
			files: {
				'dependency.js': { body: `log('dependency')`, delay: 100 },
				'defer.js': { body: `log('defer')`, delay: 400 },
			},
			expected: ['dependency', 'async module', 'defer'],
		},
		{
			id: 'parser-module-async-external',
			title: 'An async external module runs as soon as it has loaded, without waiting for the defer scripts before it',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
				<html>
					<head>
						<script defer src="defer.js"></script>
						<script type="module" async src="module.js"></script>
					</head>
					<body></body>
				</html>`,
			files: {
				'module.js': { body: `log('async module')`, delay: 100 },
				'defer.js': { body: `log('defer')`, delay: 400 },
			},
			expected: ['async module', 'defer'],
		},
		{
			id: 'inline-module-unresolvable-import',
			title: "An inline module with an import that can't be resolved doesn't delay the scripts after it",
			spec: `${HTML}webappapis.html#fetch-an-inline-module-script-graph`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							const start = performance.now();
							document.addEventListener('DOMContentLoaded', () => {
								log('DOMContentLoaded', performance.now() - start < 700 ? 'at once' : 'late');
							});
						</script>
						<script type="module">
							import 'bare-specifier';
							log('never runs');
						</script>
						<script type="module">
							log('next');
						</script>
					</head>
					<body></body>
				</html>`,
			expected: ['next', 'DOMContentLoaded at once'],
		},
		{
			id: 'inline-module-syntax-error',
			title: "An inline module with a syntax error doesn't delay the scripts after it",
			spec: `${HTML}webappapis.html#creating-a-javascript-module-script`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							const start = performance.now();
							document.addEventListener('DOMContentLoaded', () => {
								log('DOMContentLoaded', performance.now() - start < 700 ? 'at once' : 'late');
							});
						</script>
						<script type="module">
							log('never runs');
							}{
						</script>
						<script type="module">
							log('next');
						</script>
					</head>
					<body></body>
				</html>`,
			expected: ['next', 'DOMContentLoaded at once'],
		},
		{
			id: 'inline-module-import-throws',
			title: "An inline module that imports a module that throws doesn't run, and doesn't delay the scripts after it",
			spec: `${HTML}webappapis.html#run-a-module-script`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							const start = performance.now();
							document.addEventListener('DOMContentLoaded', () => {
								log('DOMContentLoaded', performance.now() - start < 700 ? 'at once' : 'late');
							});
						</script>
						<script type="module">
							import './throws.js';
							log('never runs');
						</script>
						<script type="module">
							log('next');
						</script>
					</head>
					<body></body>
				</html>`,
			files: { 'throws.js': `log('dependency'); throw new Error('expected by the test');` },
			expected: ['dependency', 'next', 'DOMContentLoaded at once'],
		},
		{
			id: 'inline-module-import-not-found',
			title: "An inline module with an import that doesn't load fires error, and doesn't delay the scripts after it",
			spec: `${HTML}webappapis.html#fetch-an-inline-module-script-graph`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							const start = performance.now();
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
							document.addEventListener('DOMContentLoaded', () => {
								log('DOMContentLoaded', performance.now() - start < 700 ? 'at once' : 'late');
							});
						</script>
						<script id="module" type="module">
							import './not-found.js';
							log('never runs');
						</script>
						<script type="module">
							log('next');
						</script>
					</head>
					<body></body>
				</html>`,
			expected: ['error event on module', 'next', 'DOMContentLoaded at once'],
		},

		// ---- type, language, nomodule, for and event ----
		{
			id: 'nomodule',
			title: 'Classic scripts with nomodule neither run nor fire events, and modules ignore the attribute',
			spec: `${HTML}scripting.html#attr-script-nomodule`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('load', (event) => log('load event on', event.target.id), true);
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script nomodule>
							log('inline nomodule');
						</script>
						<script nomodule id="external" src="a.js"></script>
						<script nomodule type="module">
							log('module');
						</script>
						<script>
							log('inline');
						</script>
					</body>
				</html>`,
			files: { 'a.js': `log('external nomodule')` },
			expected: ['inline', 'module'],
		},
		{
			id: 'for-event',
			title: 'A classic script with for and event attributes runs only for the onload event of window, and at once',
			spec: `${HTML}scripting.html#script-processing-for`,
			html: `<!doctype html>
				<html>
					<body>
						<script for="button" event="onclick">
							log('for button');
						</script>
						<script for="window" event="onresize">
							log('for window onresize');
						</script>
						<script for="window" event="onload">
							log('for window onload', document.readyState);
						</script>
						<script for=" WINDOW " event=" onLoad() ">
							log('any case, with whitespace and parentheses');
						</script>
						<script for="button">
							log('for without event');
						</script>
					</body>
				</html>`,
			expected: ['for window onload loading', 'any case, with whitespace and parentheses', 'for without event'],
		},
		{
			id: 'for-event-module',
			title: 'Module scripts ignore the for and event attributes',
			spec: `${HTML}scripting.html#script-processing-for`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module" for="button" event="onclick">
							log('module');
						</script>
					</body>
				</html>`,
			expected: ['module'],
		},
		{
			id: 'type-javascript-mime-types',
			title: 'Any JavaScript MIME type, in any case, makes a classic script',
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="text/javascript">
							log('text/javascript');
						</script>
						<script type="Application/X-JavaScript">
							log('Application/X-JavaScript');
						</script>
						<script type="text/jscript">
							log('text/jscript');
						</script>
						<script type="text/javascript1.5">
							log('text/javascript1.5');
						</script>
						<script type="text/javascript; charset=utf-8">
							log('with a parameter, which makes it a data block');
						</script>
						<script type="text/babel">
							log('not a JavaScript type');
						</script>
					</body>
				</html>`,
			expected: ['text/javascript', 'Application/X-JavaScript', 'text/jscript', 'text/javascript1.5'],
		},
		{
			id: 'type-language-variants',
			title: 'Without a type, the language attribute decides whether a script runs',
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script language="JavaScript1.5">
							log('JavaScript1.5');
						</script>
						<script language="">
							log('empty language');
						</script>
						<script language="vbscript">
							log('vbscript');
						</script>
						<script language=" javascript ">
							log('whitespace around language');
						</script>
						<script type="text/javascript" language="vbscript">
							log('type wins over language');
						</script>
					</body>
				</html>`,
			expected: ['JavaScript1.5', 'empty language', 'type wins over language'],
		},
		{
			id: 'type-empty',
			title: 'An empty type means JavaScript, whatever language says',
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="">
							log('empty type');
						</script>
						<script type="" language="vbscript">
							log('empty type wins over language');
						</script>
					</body>
				</html>`,
			expected: ['empty type', 'empty type wins over language'],
		},
		{
			id: 'type-attribute-kept',
			title: 'A script finds its type attribute as it is in the HTML',
			spec: `${HTML}scripting.html#attr-script-type`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="">
							log(JSON.stringify(document.currentScript.getAttribute('type')));
						</script>
						<script type="text/javascript">
							log(JSON.stringify(document.currentScript.getAttribute('type')));
						</script>
						<script>
							log(JSON.stringify(document.currentScript.getAttribute('type')));
						</script>
					</body>
				</html>`,
			expected: ['""', '"text/javascript"', 'null'],
		},
		{
			id: 'type-whitespace',
			title: 'Whitespace around a JavaScript MIME type is ignored',
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script type=" text/javascript ">
							log('ran');
						</script>
						<script type=" ">
							log('only whitespace, which is not a type');
						</script>
					</body>
				</html>`,
			expected: ['ran'],
		},
		{
			id: 'type-module-whitespace',
			title: "Whitespace around the type module isn't ignored, so the script is a data block",
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script type=" module ">
							log('module with whitespace');
						</script>
						<script type="module">
							log('module');
						</script>
					</body>
				</html>`,
			expected: ['module'],
			// Firefox ignores the whitespace
			native: { firefox: ['module with whitespace', 'module'] },
		},
		{
			id: 'type-importmap-whitespace',
			title: "Whitespace around the type importmap isn't ignored, so the import map is a data block",
			spec: `${HTML}scripting.html#script-processing-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script type=" importmap ">
							{ "imports": { "dependency": "./dependency.js" } }
						</script>
						<script type="module">
							import('dependency').then(
								() => log('mapped'),
								(error) => log('not mapped:', error.name),
							);
						</script>
					</body>
				</html>`,
			files: { 'dependency.js': '' },
			expected: ['not mapped: TypeError'],
			// Firefox ignores the whitespace
			native: { firefox: ['mapped'] },
		},
		{
			id: 'data-block',
			title: "Scripts of an unknown type are data: they don't run, don't load, and fire no events",
			spec: `${HTML}scripting.html#data-block`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('load', (event) => log('load event on', event.target.id), true);
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script id="data" type="application/json">
							{ "answer": 42 }
						</script>
						<script id="template" type="text/x-template" src="a.js"></script>
						<script>
							log(JSON.parse(document.getElementById('data').textContent).answer);
						</script>
					</body>
				</html>`,
			files: { 'a.js': `log('external data block')` },
			expected: ['42'],
		},

		// ---- import maps and speculation rules ----
		{
			id: 'importmap-parser',
			title: 'An import map applies to the module scripts after it',
			spec: `${HTML}webappapis.html#register-an-import-map`,
			html: `<!doctype html>
				<html>
					<head>
						<script type="importmap">
							{ "imports": { "dependency": "./dependency.js" } }
						</script>
					</head>
					<body>
						<script type="module">
							import name from 'dependency';
							log(name);
						</script>
					</body>
				</html>`,
			files: { 'dependency.js': `export default 'dependency'` },
			expected: ['dependency'],
		},
		{
			id: 'importmap-multiple',
			title: 'Several import maps are merged, and the first rule for a specifier wins',
			spec: `${HTML}webappapis.html#merge-existing-and-new-import-maps`,
			html: `<!doctype html>
				<html>
					<head>
						<script type="importmap">
							{ "imports": { "a": "./a.js" } }
						</script>
						<script type="importmap">
							{ "imports": { "a": "./b.js", "b": "./b.js" } }
						</script>
					</head>
					<body>
						<script type="module">
							import a from 'a';
							import b from 'b';
							log(a, b);
						</script>
					</body>
				</html>`,
			files: { 'a.js': `export default 'a'`, 'b.js': `export default 'b'` },
			expected: ['a b'],
			// Firefox 159 uses only the first import map
			native: { firefox: 'unsupported' },
		},
		{
			id: 'importmap-after-inline-module',
			title: "An import map doesn't apply to the inline modules before it, whose imports are already resolved",
			spec: `${HTML}webappapis.html#fetch-an-inline-module-script-graph`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">
							import 'dependency';
							log('module before the import map');
						</script>
						<script type="importmap">
							{ "imports": { "dependency": "./dependency.js" } }
						</script>
						<script type="module">
							import 'dependency';
							log('module after the import map');
						</script>
					</body>
				</html>`,
			files: { 'dependency.js': '' },
			expected: ['module after the import map'],
			// Firefox 159 ignores import maps after the first module, so the second module fails too
			native: { firefox: [] },
		},
		{
			id: 'importmap-already-resolved',
			title: 'An import map rule for a URL that a module already imported is dropped, for later modules too',
			spec: `${HTML}webappapis.html#resolved-module-set`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">
							import name from './a.js';
							log(name);
						</script>
						<script type="importmap">
							{ "imports": { "./a.js": "./b.js" } }
						</script>
						<script type="module">
							import name from './a.js';
							log(name);
						</script>
					</body>
				</html>`,
			files: { 'a.js': `export default 'a'`, 'b.js': `export default 'b'` },
			expected: ['a', 'a'],
		},
		{
			id: 'importmap-dynamic',
			title: 'An import map that a script inserts applies to an import() right after it',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							const importMap = document.createElement('script');
							importMap.type = 'importmap';
							importMap.textContent = '{ "imports": { "dependency": "./dependency.js" } }';
							document.body.append(importMap);
							import('dependency').then((module) => log(module.default));
						</script>
					</body>
				</html>`,
			files: { 'dependency.js': `export default 'dependency'` },
			expected: ['dependency'],
		},
		{
			id: 'importmap-external',
			title: "Import maps can't be external: with a src, the script fires error and the parser goes on",
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script id="map" type="importmap" src="importmap.json"></script>
						<script type="module">
							import('dependency').catch((error) => log('not mapped:', error.name));
						</script>
					</body>
				</html>`,
			files: { 'importmap.json': '{ "imports": { "dependency": "./dependency.js" } }', 'dependency.js': '' },
			// the event and the end of the parser are tasks of different sources
			expected: [['error event on map', 'not mapped: TypeError']],
		},
		{
			id: 'importmap-invalid-json',
			title: 'An import map that is not valid JSON is reported to window.onerror, and later scripts still run',
			spec: `${HTML}webappapis.html#register-an-import-map`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							window.onerror = (message, url, line, column, error) => log('onerror:', error.name);
						</script>
					</head>
					<body>
						<script type="importmap">
							{ not JSON
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['onerror: SyntaxError', 'next'],
			// WebKit reports the error only to the console
			native: { webkit: ['next'] },
		},
		{
			id: 'speculationrules',
			title: 'Speculation rules in the HTML prefetch the links of the page that they match',
			spec: `${HTML}speculative-loading.html#speculation-rules`,
			html: `<!doctype html>
				<html>
					<head>
						<script src="was-prefetched.js"></script>
					</head>
					<body>
						<a id="link">next page</a>
						<script>
							const query = '?' + Math.random();
							document.getElementById('link').href = '{{cross-origin}}/script-execution/speculationrules/next.html' + query;
							wasPrefetched(query, 1500).then(log);
						</script>
						<script type="speculationrules">
							{ "prefetch": [{ "where": { "selector_matches": "#link" }, "eagerness": "immediate" }] }
						</script>
					</body>
				</html>`,
			files: speculationFiles,
			expected: ['prefetched'],
			// WebKit prefetches only https URLs, and Firefox 159 has no speculation rules
			native: { firefox: 'unsupported', webkit: 'unsupported' },
			settle: 2200,
		},
		{
			id: 'speculationrules-list',
			title: 'Speculation rules that a script inserts prefetch the URLs that they list',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script src="was-prefetched.js"></script>
					</head>
					<body>
						<script>
							const query = '?' + Math.random();
							const url = '{{cross-origin}}/script-execution/speculationrules-list/next.html' + query;
							const rules = document.createElement('script');
							rules.type = 'speculationrules';
							rules.textContent = JSON.stringify({ prefetch: [{ urls: [url], eagerness: 'immediate' }] });
							document.body.append(rules);
							wasPrefetched(query, 1500).then(log);
						</script>
					</body>
				</html>`,
			files: speculationFiles,
			expected: ['prefetched'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
			settle: 2200,
		},

		{
			id: 'speculationrules-removed',
			title: 'Speculation rules that a script inserts and removes at once prefetch nothing',
			spec: `${HTML}webappapis.html#unregister-speculation-rules`,
			html: `<!doctype html>
				<html>
					<head>
						<script src="was-prefetched.js"></script>
					</head>
					<body>
						<script>
							const query = '?' + Math.random();
							const url = '{{cross-origin}}/script-execution/speculationrules-removed/next.html' + query;
							const rules = document.createElement('script');
							rules.type = 'speculationrules';
							rules.textContent = JSON.stringify({ prefetch: [{ urls: [url], eagerness: 'immediate' }] });
							document.body.append(rules);
							rules.remove();
							wasPrefetched(query, 500).then(log);
						</script>
					</body>
				</html>`,
			files: speculationFiles,
			expected: ['not prefetched'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
			settle: 1200,
		},
		{
			id: 'speculationrules-reinserted',
			title: 'Speculation rules that were removed apply again when the same script is inserted again',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
				<html>
					<head>
						<script src="was-prefetched.js"></script>
					</head>
					<body>
						<script>
							const query = '?' + Math.random();
							const url = '{{cross-origin}}/script-execution/speculationrules-reinserted/next.html' + query;
							const rules = document.createElement('script');
							rules.type = 'speculationrules';
							rules.textContent = JSON.stringify({ prefetch: [{ urls: [url], eagerness: 'immediate' }] });
							document.body.append(rules);
							rules.remove();
							document.body.append(rules);
							wasPrefetched(query, 1000).then(log);
						</script>
					</body>
				</html>`,
			files: speculationFiles,
			expected: ['prefetched'],
			// Chromium ignores a rules script that is inserted again
			native: { chromium: ['not prefetched'], firefox: 'unsupported', webkit: 'unsupported' },
			settle: 1700,
		},

		// ---- where the script is in the markup ----
		{
			id: 'declarative-shadow-script',
			title: 'A script in a declarative shadow root runs in document order, without document.currentScript',
			spec: `${HTML}scripting.html#attr-template-shadowrootmode`,
			html: `<!doctype html>
				<html>
					<body>
						<div>
							<template shadowrootmode="open">
								<script>
									log('shadow root', document.currentScript);
								</script>
							</template>
						</div>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['shadow root null', 'next'],
		},
		{
			id: 'template-content-script',
			title: "A script in a template doesn't run, but a clone of it runs when it's inserted",
			spec: `${HTML}scripting.html#the-template-element`,
			html: `<!doctype html>
				<html>
					<body>
						<template id="template"><script>log('clone')</script></template>
						<script>
							const { content } = document.getElementById('template');
							log('nodes in the template:', content.childNodes.length);
							document.body.append(content.cloneNode(true));
						</script>
					</body>
				</html>`,
			expected: ['nodes in the template: 1', 'clone'],
		},
		{
			id: 'template-for-dom-visibility',
			title:
				'Scripts in a template that fills in an earlier part of the page see the elements before them, and not those after',
			spec: `${HTML}scripting.html#attr-template-for`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="target"><?marker name="content"></p>
						<script>
							const target = document.getElementById('target');
							log('before:', target.children.length);
						</script>
						<template for="content">
							<i></i>
							<script>
								log('inline in', document.currentScript.parentNode.id, target.querySelectorAll('i').length);
							</script>
							<script src="external.js"></script>
							<i></i>
						</template>
						<script>
							log('after:', target.querySelectorAll('i').length, document.querySelector('template'));
						</script>
					</body>
				</html>`,
			files: {
				'external.js': `log('external in', document.currentScript.parentNode.id, target.querySelectorAll('i').length);`,
			},
			expected: ['before: 0', 'inline in target 1', 'external in target 1', 'after: 2 null'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'template-for-replaces-scripts',
			title:
				'Scripts that wait for the end of the page still run after a template has replaced the part that they are in',
			spec: `${HTML}scripting.html#prepare-content-patching`,
			html: `<!doctype html>
				<html>
					<body>
						<div id="target"><?start name="content">
							<script defer src="deferred.js"></script>
							<script type="module">log('module');</script>
						<?end></div>
						<template for="content"><script defer src="new.js"></script></template>
						<script>
							log('scripts:', document.querySelectorAll('#target script').length);
						</script>
					</body>
				</html>`,
			files: { 'deferred.js': `log('deferred');`, 'new.js': `log('new');` },
			expected: ['scripts: 1', 'deferred', 'module', 'new'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'template-for-without-marker',
			title: "Scripts in a template that doesn't find the part of the page that it's for don't run",
			spec: `${HTML}scripting.html#prepare-content-patching`,
			html: `<!doctype html>
				<html>
					<body>
						<p><?marker name="other"></p>
						<template for="content"><script>log('script')</script></template>
						<script>
							log(document.querySelector('template').content.childNodes.length);
						</script>
					</body>
				</html>`,
			expected: ['1'],
		},
		{
			id: 'declarative-shadow-script-sees-previous-nodes',
			title: 'A script in a declarative shadow root sees what comes before it, and not what comes after it',
			spec: `${HTML}parsing.html#parsing-main-inhead`,
			html: `<!doctype html>
				<html>
					<body>
						<div id="host"><template shadowrootmode="open"><p>1</p><script>
							const root = document.getElementById('host').shadowRoot;
							log(root.querySelectorAll('p').length);
						</script><table>2<tr><td><script>
							log(root.querySelectorAll('p, td').length, root.querySelector('table').previousSibling.data);
						</script></td><td></td></tr>3</table><p>4</p></template></div>
					</body>
				</html>`,
			expected: ['1', '2 2'],
		},
		{
			id: 'declarative-shadow-options',
			title: 'A script in a declarative shadow root sees its options, and the templates and shadow roots before it',
			spec: `${HTML}scripting.html#attr-template-shadowrootslotassignment`,
			html: `<!doctype html>
				<html>
					<body>
						<div><template shadowrootmode="open" shadowrootdelegatesfocus shadowrootserializable>
							<template><p>1</p></template>
							<section><template shadowrootmode="open"><p>2</p></template></section>
							<script>
								const root = document.querySelector('div').shadowRoot;
								log(root.delegatesFocus, root.serializable, root.querySelectorAll('template').length);
								log(root.querySelector('section').shadowRoot.textContent);
							</script>
						</template></div>
						<template id="template">
							<section><template shadowrootmode="open" shadowrootclonable><p>3</p></template></section>
						</template>
						<script>
							const copy = document.getElementById('template').content.cloneNode(true);
							log(copy.querySelector('section').shadowRoot.textContent, copy.querySelectorAll('template').length);
						</script>
					</body>
				</html>`,
			expected: ['true true 1', '2', '3 0'],
		},
		{
			id: 'noscript-content',
			title: 'The content of noscript is text, so the scripts in it never run',
			spec: `${HTML}scripting.html#the-noscript-element`,
			html: `<!doctype html>
				<html>
					<body>
						<noscript>
							<script>
								log('noscript');
							</script>
						</noscript>
						<script>
							log('elements in noscript:', document.querySelector('noscript').children.length);
						</script>
					</body>
				</html>`,
			expected: ['elements in noscript: 0'],
		},
		{
			id: 'noscript-in-head',
			title: 'The content of noscript in the head is text too',
			spec: `${HTML}scripting.html#the-noscript-element`,
			html: `<!doctype html>
				<html>
					<head>
						<noscript><script>log('noscript')</script></noscript>
						<script>
							log('elements in noscript:', document.querySelector('noscript').children.length);
						</script>
					</head>
					<body></body>
				</html>`,
			expected: ['elements in noscript: 0'],
		},
		{
			id: 'noscript-with-quotes-in-attributes',
			title: 'The content of noscript is text, whatever characters its attributes have',
			spec: `${HTML}parsing.html#before-attribute-value-state`,
			html: `<!doctype html>
				<html>
					<body>
						<noscript title=don't><script>log('noscript 1')</script></noscript>
						<noscript title="a><!--flush-->b"><script>log('noscript 2')</script></noscript>
						<noscript title="1<2"><script>log('noscript 3')</script></noscript>
						<svg><script/></svg>
						<noscript></noscript><noscript><script>log('noscript 5')</script></noscript>
						<!-- <noscript> -->
						<script>
							log([...document.querySelectorAll('noscript')].map((element) => element.childNodes.length));
						</script>
					</body>
				</html>`,
			expected: ['1,1,1,0,1'],
		},
		{
			id: 'script-in-raw-text-elements',
			title: 'Script tags in comments and in elements that contain only text are text',
			spec: `${HTML}parsing.html#generic-raw-text-element-parsing-algorithm`,
			html: `<!doctype html>
				<html>
					<head>
						<title><script>log('title')</script></title>
						<style><script>log('style')</script></style>
					</head>
					<body>
						<!-- <script>log('comment')</script> -->
						<textarea><script>log('textarea')</script></textarea>
						<xmp><script>log('xmp')</script></xmp>
						<noembed><script>log('noembed')</script></noembed>
						<noframes><script>log('noframes')</script></noframes>
						<iframe><script>log('iframe')</script></iframe>
						<script>
							log('script');
						</script>
					</body>
				</html>`,
			expected: ['script'],
		},
		{
			id: 'script-in-table-and-select',
			title: 'Scripts directly in table, tr and select stay there, and run',
			spec: `${HTML}parsing.html#parsing-main-intable`,
			html: `<!doctype html>
				<html>
					<body>
						<table>
							<script>
								log(document.currentScript.parentNode.tagName);
							</script>
							<tr>
								<script>
									log(document.currentScript.parentNode.tagName);
								</script>
							</tr>
						</table>
						<select>
							<script>
								log(document.currentScript.parentNode.tagName);
							</script>
						</select>
					</body>
				</html>`,
			expected: ['TABLE', 'TR', 'SELECT'],
		},
		{
			id: 'script-moved-in-front-of-table',
			title: 'The parser moves what is not allowed in a table in front of it, and a script in there runs',
			spec: `${HTML}parsing.html#foster-parent`,
			html: `<!doctype html>
<html>
	<body>
		<table><tr><td>1</td></tr><!--flush-->
			<div id="moved">
				<style>
					#moved { color: rgb(1, 2, 3); }
				</style><!--flush-->
				<template><i></i></template>
				<script>
					const moved = document.currentScript.parentNode;
					log(moved.id, moved.nextElementSibling.tagName);
					log([...moved.children].map((child) => child.tagName).join(' '));
					log(moved.querySelector('template').content.childElementCount, moved.querySelector('style').sheet.cssRules.length);
				</script>
			</div><!--flush-->
			<tr><td>2</td></tr>
		</table>
		<script>
			log(document.querySelectorAll('table > tbody > tr').length, document.querySelector('table script'));
		</script>
	</body>
</html>`,
			expected: ['moved TABLE', 'STYLE TEMPLATE SCRIPT', '1 1', '2 null'],
		},
		{
			id: 'scripts-in-misnested-tags',
			title: 'The parser moves the elements around a script when tags are misnested, but the script runs only once',
			spec: `${HTML}parsing.html#adoption-agency-algorithm`,
			html: `<!doctype html>
<html>
	<body>
		<b id="bold"><div id="block"><p id="first">1</p><!--flush-->
			<script>
				log('script');
			</script>
			<table><tr><td id="cell">2</td></tr></table>
			<script id="removed">
				document.currentScript.remove();
			</script><!--flush--></b></div>
		<script>
			const path = (node) => (node === document.body ? '' : path(node.parentNode) + '/' + node.localName);
			log(path(document.querySelector('#first')), path(document.querySelector('table')));
			log(path(document.querySelector('#block script')), document.querySelectorAll('b').length);
			log(document.querySelector('#removed'));
		</script>
	</body>
</html>`,
			expected: ['script', '/div/b/p /div/b/table', '/div/b/script 2', 'null'],
		},
		{
			id: 'script-after-misnested-text',
			title: 'Text in misnested tags that arrives in parts is complete for the scripts after it',
			spec: `${HTML}parsing.html#adoption-agency-algorithm`,
			html: `<!doctype html>
<html>
	<body>
		<a href="#one"><div id="one">Read <!--flush-->more<!--flush--></a> here</div>
		<b><p id="two">a<script>document.write('b');</script>c</b>d</p>
		<script>
			const text = (id) => document.getElementById(id).innerText;
			log(text('one'), text('two'), document.querySelectorAll('b').length);
		</script>
	</body>
</html>`,
			expected: ['Read more here abcd 2'],
		},
		{
			id: 'script-changes-misnested-element',
			title: 'The parser moves what a script has added to an element along with the rest of its content',
			spec: `${HTML}parsing.html#adoption-agency-algorithm`,
			html: `<!doctype html>
<html>
	<body>
		<a href="#link">1<div id="moved">2<script>
			document.currentScript.after('added by the script');
		</script></a>3</div>
		<script>
			log(document.querySelector('#moved > a').innerText, document.getElementById('moved').innerText);
		</script>
	</body>
</html>`,
			expected: ['2added by the script 2added by the script3'],
		},
		{
			id: 'scripts-after-unclosed-svg-title',
			title: 'In an svg, a title contains tags, and one that closes itself is empty, so the scripts after it run',
			spec: `${HTML}parsing.html#parsing-main-inforeign`,
			html: `<!doctype html>
<html>
	<body>
		<svg><title/><script>log(1, document.querySelector('title').childNodes.length);</script></svg>
		<svg><title><p id="p">a</p><script>log(2, document.getElementById('p').parentNode.localName);</script></title></svg>
		<svg><g><title>b<script>log(3, document.currentScript.parentNode.localName);</script></g></svg>
		<script>
			log(4, document.scripts.length);
		</script>
	</body>
</html>`,
			expected: ['1 0', '2 title', '3 title', '4 3'],
		},
		{
			id: 'scripts-between-odd-tags',
			title: 'Quotes, spaces and comments at unusual places in tags do not hide the scripts after them',
			spec: `${HTML}parsing.html#tokenization`,
			html: `<!doctype html>
<html>
	<body>
		<p ="a><script>log(1);</script></p>
		<p title=a"b><script>log(2);</script></p title="</p>">
		<h1></h1 title="><textarea>"><script>log(3);</script
			data-a=">">
		<textarea><script>log('text');</script></textarea ><script>log(4);</script/>
		<!--><script>log(5);</script><!-- a --!><script>log(6);</script>
		<p title="</script>" / class='<!--'><script>log(7);</script></p>
		<script>log(8); '<!-- <script></script> -->';</script>
		<script>
			log(document.scripts.length, document.querySelectorAll('textarea').length);
		</script>
	</body>
</html>`,
			expected: ['1', '2', '3', '4', '5', '6', '7', '8', '9 1'],
		},
		{
			id: 'svg-script-parser',
			title: 'A script in an inline svg runs in document order, like a classic script',
			spec: 'https://svgwg.org/svg2-draft/interact.html#ScriptElement',
			html: `<!doctype html>
				<html>
					<body>
						<svg>
							<script>
								log('svg');
								log(document.currentScript.namespaceURI);
							</script>
						</svg>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['svg', 'http://www.w3.org/2000/svg', 'next'],
		},
		{
			id: 'html-without-optional-tags',
			title: 'The parser creates the html, head and body elements that the HTML leaves out',
			spec: `${HTML}parsing.html#parsing-main-inhead`,
			html: `<!doctype html>
				<title>no html, head or body tags</title>
				<p>text</p>
				<script>
					log(document.head.tagName, document.body.tagName, document.currentScript.parentNode.tagName);
				</script>`,
			expected: ['HEAD BODY BODY'],
		},
		{
			id: 'html-only-a-script',
			title: 'A script at the start of a page without head tags is in the head, and there is no body yet',
			spec: `${HTML}parsing.html#parsing-main-inhead`,
			html: `<!doctype html>
				<script>
					log(document.currentScript.parentNode.tagName, document.body);
				</script>`,
			expected: ['HEAD null'],
		},
		{
			id: 'html-no-body-in-head-script',
			title: 'document.body is null while a script in the head runs',
			spec: `${HTML}dom.html#dom-document-body`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							log('in head:', document.body);
						</script>
					</head>
					<body>
						<script>
							log('in body:', document.body.tagName);
						</script>
					</body>
				</html>`,
			expected: ['in head: null', 'in body: BODY'],
		},
		{
			id: 'html-without-head-end-tag',
			title: 'The body start tag closes the head if its end tag is left out',
			spec: `${HTML}parsing.html#parsing-main-inhead`,
			html: `<!doctype html>
				<html>
					<head>
						<title>no head end tag</title>
					<body>
						<script>
							log(document.body.parentNode.tagName, document.head.contains(document.body));
						</script>
					</body>
				</html>`,
			expected: ['HTML false'],
		},
		{
			id: 'script-after-body-end-tag',
			title: 'Scripts after the end tags of body and html are added to the body, and run',
			spec: `${HTML}parsing.html#parsing-main-afterbody`,
			html: `<!doctype html>
				<html>
					<body>
						<p>text</p>
					</body>
					<script>
						log('after body:', document.currentScript.parentNode.tagName);
					</script>
				</html>
				<script>
					log('after html:', document.currentScript.parentNode.tagName);
				</script>`,
			expected: ['after body: BODY', 'after html: BODY'],
		},

		// ---- the text of the script ----
		{
			id: 'script-text-double-escaped',
			title: "In a script, an end tag that belongs to a script tag after <!-- doesn't end the script",
			spec: `${HTML}parsing.html#script-data-double-escaped-state`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							<!--
							const html = '<script>x</script>';
							log(html.length);
							-->
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['18', 'next'],
		},
		{
			id: 'script-html-comments',
			title: 'HTML comment tokens start comments in classic scripts, and are syntax errors in modules',
			spec: `${ECMASCRIPT}#sec-html-like-comments`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							<!-- log('comment');
							log('classic');
							--> log('comment');
						</script>
						<script type="module">
							<!-- log('comment');
							log('module');
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['classic', 'next'],
		},
		{
			id: 'classic-script-hashbang',
			title: 'An inline classic script can start with a hashbang comment',
			spec: `${ECMASCRIPT}#sec-hashbang`,
			html: `<!doctype html>
				<html>
					<body>
						<script>#!/usr/bin/env node
							log('ran');
						</script>
					</body>
				</html>`,
			expected: ['ran'],
		},
		{
			id: 'inline-module-hashbang',
			title: 'An inline module can start with a hashbang comment',
			spec: `${ECMASCRIPT}#sec-hashbang`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">#!/usr/bin/env node
							log('ran');
						</script>
					</body>
				</html>`,
			expected: ['ran'],
		},
		{
			id: 'unclosed-script-eof',
			title: 'A script without an end tag, for example in a truncated response, never runs',
			spec: `${HTML}parsing.html#parsing-main-incdata`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('complete');
						</script>
						<script>
							log('truncated');
							`,
			expected: ['complete'],
		},
		{
			id: 'inline-script-split-across-chunks',
			title: 'An inline script that arrives in several chunks runs once, with its whole text',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('first statement');
							<!--flush-->
							log('second <!--flush-->statement');
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['first statement', 'second statement', 'next'],
		},
		{
			id: 'inline-script-split-after-greater-than',
			title: 'An inline script runs with its whole text if a chunk ends in a > that is part of the script',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('first statement');
							log(2 ><!--flush--> 1);
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['first statement', 'true', 'next'],
		},
		{
			id: 'inline-script-split-in-tags',
			title: 'An inline script runs once if chunks end in its start tag or its end tag',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<scr<!--flush-->ipt>
							log('ran');
						</scr<!--flush-->ipt>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['ran', 'next'],
		},
		{
			id: 'html-encoding-of-inline-scripts',
			title: 'The text of inline scripts is decoded with the encoding of the page',
			spec: `${HTML}parsing.html#determining-the-character-encoding`,
			// the server sends the page as UTF-8, in which é is two bytes, and in windows-1252 each byte is a character
			headers: { 'content-type': 'text/html; charset=windows-1252' },
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log(...Array.from('é', (character) => character.charCodeAt(0)));
						</script>
					</body>
				</html>`,
			expected: ['195 169'],
		},
		{
			id: 'non-html-document-response',
			title: 'A page sent as text/plain is shown as text, and no script in it runs',
			spec: `${HTML}browsing-the-web.html#loading-a-document`,
			headers: { 'content-type': 'text/plain; charset=utf-8' },
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('ran');
						</script>
					</body>
				</html>`,
			expected: [],
		},

		// ---- global scope ----
		{
			id: 'global-scope-across-scripts',
			title: 'Top-level let, const and class are visible in later scripts, but are not properties of window',
			spec: `${ECMASCRIPT}#sec-globaldeclarationinstantiation`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let a = 1;
							const b = 2;
							class C {}
						</script>
						<script>
							log(a, b, typeof C);
							log(window.a, window.b, window.C);
						</script>
					</body>
				</html>`,
			expected: ['1 2 function', 'undefined undefined undefined'],
		},
		{
			id: 'global-duplicate-let',
			title: 'A script that declares a let that an earlier script declared is a syntax error, and none of it runs',
			spec: `${ECMASCRIPT}#sec-globaldeclarationinstantiation`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let count = 1;
						</script>
						<script>
							log('never runs');
							let count = 2;
						</script>
						<script>
							log(count);
						</script>
					</body>
				</html>`,
			expected: ['1'],
		},
		{
			id: 'global-names-of-window-members',
			title: 'Scripts can declare globals with the names of properties of window',
			spec: `${ECMASCRIPT}#sec-globaldeclarationinstantiation`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let innerHeight = 'my innerHeight';
							const history = 'my history';
							function visualViewport() {}
						</script>
						<script>
							log(innerHeight);
							log(history);
							log(typeof visualViewport);
						</script>
					</body>
				</html>`,
			expected: ['my innerHeight', 'my history', 'function'],
		},
		{
			id: 'global-window-name',
			title: 'window.name is empty in a page that was not opened with a name',
			spec: `${HTML}nav-history-apis.html#dom-name`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log(JSON.stringify(window.name));
						</script>
					</body>
				</html>`,
			expected: ['""'],
		},

		// ---- src, base URL, encoding and fetching ----
		{
			id: 'src-empty',
			title: "A script with an empty src fires error in a task, and doesn't block the parser",
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="empty" src=""></script>
						<script>
							log('next');
							document.getElementById('empty').addEventListener('error', () => log('error event'));
						</script>
					</body>
				</html>`,
			expected: ['next', 'error event'],
		},
		{
			id: 'src-invalid',
			title: "A script whose src isn't a valid URL fires error in a task, and doesn't block the parser",
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script id="invalid" src="https://["></script>
						<script>
							log('next');
							document.getElementById('invalid').addEventListener('error', () => log('error event'));
						</script>
					</body>
				</html>`,
			expected: ['next', 'error event'],
		},
		{
			id: 'base-href',
			title: 'The src of a script is relative to the base element',
			spec: `${HTML}urls-and-fetching.html#document-base-url`,
			html: `<!doctype html>
				<html>
					<head>
						<base href="sub/" />
						<script src="a.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'a.js': `log('a.js')`, 'sub/a.js': `log('sub/a.js')` },
			expected: ['sub/a.js'],
		},
		{
			id: 'base-href-module-import',
			title: 'The imports of an inline module are relative to the base element',
			spec: `${HTML}webappapis.html#resolve-a-module-specifier`,
			html: `<!doctype html>
				<html>
					<head>
						<base href="sub/" />
						<script type="module">
							import name from './a.js';
							log(name);
						</script>
					</head>
					<body></body>
				</html>`,
			files: { 'a.js': `export default 'a.js'`, 'sub/a.js': `export default 'sub/a.js'` },
			expected: ['sub/a.js'],
		},
		{
			id: 'base-href-dynamic-import',
			title: 'An import() in an inline classic script is relative to the base element',
			spec: `${HTML}webappapis.html#resolve-a-module-specifier`,
			html: `<!doctype html>
				<html>
					<head>
						<base href="sub/" />
						<script>
							import('./a.js').then((module) => log(module.default));
						</script>
					</head>
					<body></body>
				</html>`,
			files: { 'a.js': `export default 'a.js'`, 'sub/a.js': `export default 'sub/a.js'` },
			expected: ['sub/a.js'],
			// WebKit resolves import() in inline scripts against the URL of the page
			native: { webkit: ['a.js'] },
		},
		{
			id: 'charset-document-encoding',
			title: 'A classic script without a charset of its own is decoded with the encoding of the page',
			spec: `${HTML}scripting.html#script-processing-encoding`,
			headers: { 'content-type': 'text/html; charset=windows-1252' },
			html: `<!doctype html>
				<html>
					<body>
						<script src="windows-1252.js"></script>
					</body>
				</html>`,
			files: {
				'windows-1252.js': {
					body: windows1252(`log('é'.charCodeAt(0))`),
					headers: { 'content-type': 'text/javascript' },
				},
			},
			expected: ['233'],
		},
		{
			id: 'charset-attribute',
			title: 'The charset attribute sets the encoding of a classic script whose response has none',
			spec: `${HTML}scripting.html#script-processing-encoding`,
			html: `<!doctype html>
				<html>
					<body>
						<script charset="windows-1252" src="windows-1252.js"></script>
					</body>
				</html>`,
			files: {
				'windows-1252.js': {
					body: windows1252(`log('é'.charCodeAt(0))`),
					headers: { 'content-type': 'text/javascript' },
				},
			},
			expected: ['233'],
		},
		{
			id: 'charset-module',
			title: 'Modules are always decoded as UTF-8, whatever the encoding of the page',
			spec: `${HTML}webappapis.html#fetch-a-single-module-script`,
			headers: { 'content-type': 'text/html; charset=windows-1252' },
			html: `<!doctype html>
				<html>
					<body>
						<script type="module" src="module.js"></script>
					</body>
				</html>`,
			files: { 'module.js': { body: `log('é'.charCodeAt(0))`, headers: { 'content-type': 'text/javascript' } } },
			expected: ['233'],
		},
		{
			id: 'fetch-crossorigin-attribute',
			title: 'With the crossorigin attribute, a script from another origin is requested with CORS',
			spec: `${HTML}scripting.html#attr-script-crossorigin`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="{{cross-origin}}/script-execution/fetch-crossorigin-attribute/plain.js"></script>
						<script
							crossorigin
							src="{{cross-origin}}/script-execution/fetch-crossorigin-attribute/crossorigin.js"
						></script>
					</body>
				</html>`,
			files: {
				'plain.js': ({ headers }) => ({
					body: `log('plain:', '${headers.origin ? 'Origin header' : 'no Origin header'}')`,
				}),
				'crossorigin.js': ({ headers }) => ({
					body: `log('crossorigin:', '${headers.origin ? 'Origin header' : 'no Origin header'}')`,
					headers: { 'access-control-allow-origin': '*' },
				}),
			},
			expected: ['plain: no Origin header', 'crossorigin: Origin header'],
		},
		{
			id: 'fetch-crossorigin-denied',
			title: "With the crossorigin attribute, a script from an origin that doesn't allow it fires error",
			spec: `${HTML}scripting.html#attr-script-crossorigin`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
						</script>
					</head>
					<body>
						<script
							id="denied"
							crossorigin
							src="{{cross-origin}}/script-execution/fetch-crossorigin-denied/a.js"
						></script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			files: { 'a.js': `log('ran')` },
			expected: ['error event on denied', 'next'],
		},
		{
			id: 'fetch-muted-errors',
			title: 'window.onerror gets the details of an error in a script from another origin only with CORS',
			spec: `${HTML}webappapis.html#muted-errors`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							window.onerror = (message, url, line, column, error) => {
								log(message === 'Script error.' ? 'muted' : 'full message', line, error?.name);
							};
						</script>
					</head>
					<body>
						<script src="{{cross-origin}}/script-execution/fetch-muted-errors/throws.js"></script>
						<script crossorigin src="{{cross-origin}}/script-execution/fetch-muted-errors/throws.js?cors"></script>
					</body>
				</html>`,
			files: {
				'throws.js': { body: `undefinedFunction()`, headers: { 'access-control-allow-origin': '*' } },
			},
			expected: ['muted 0 undefined', 'full message 1 ReferenceError'],
		},
		{
			id: 'fetch-muted-errors-throw',
			title: 'Errors that a script from another origin throws itself are muted too',
			spec: `${HTML}webappapis.html#muted-errors`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							window.onerror = (message, url, line, column, error) => {
								log(message === 'Script error.' ? 'muted' : 'full message', line, error?.name);
							};
						</script>
					</head>
					<body>
						<script src="{{cross-origin}}/script-execution/fetch-muted-errors-throw/throws.js"></script>
					</body>
				</html>`,
			files: { 'throws.js': `throw new Error('expected by the test');` },
			expected: ['muted 0 undefined'],
			// Firefox mutes only the errors that the engine throws, such as a ReferenceError
			native: { firefox: ['full message 1 Error'] },
		},

		{
			id: 'fetch-integrity-attribute',
			title: "A script runs only if it matches its integrity attribute, and fires error if it doesn't",
			spec: `${HTML}scripting.html#attr-script-integrity`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', ({ target }) => target.id && log('error event on', target.id), true);
						</script>
					</head>
					<body>
						<script integrity="sha256-clg3wYO9C/wZ+gFzrqvfuP6Fq0tCwJkvrhXl/Jcvsbk=" src="a.js"></script>
						<script
							id="mismatch"
							integrity="sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
							src="a.js?mismatch"
						></script>
					</body>
				</html>`,
			files: { 'a.js': `log('ran');` },
			expected: ['ran', 'error event on mismatch'],
		},
		{
			id: 'fetch-referrerpolicy-attribute',
			title: 'The referrerpolicy attribute sets the referrer of the request for a script',
			spec: `${HTML}scripting.html#attr-script-referrerpolicy`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="referer.js?default"></script>
						<script referrerpolicy="no-referrer" src="referer.js?no-referrer"></script>
						<script referrerpolicy="origin" src="referer.js?origin"></script>
					</body>
				</html>`,
			files: {
				'referer.js': ({ headers, url }) => ({
					body: `log('${url.search.slice(1)}:', '${headers.referer ? new URL(headers.referer as string).pathname : 'none'}')`,
				}),
			},
			expected: ['default: /script-execution/fetch-referrerpolicy-attribute/', 'no-referrer: none', 'origin: /'],
		},
		{
			id: 'document-referrer-policy',
			title: 'The referrer policy in a meta element applies to the requests for scripts',
			spec: `${HTML}semantics.html#meta-referrer`,
			html: `<!doctype html>
				<html>
					<head>
						<meta name="referrer" content="no-referrer" />
						<script src="referer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'referer.js': ({ headers }) => ({ body: `log('${headers.referer ? 'referrer' : 'no referrer'}')` }) },
			expected: ['no referrer'],
		},
		{
			id: 'document-referrer-policy-header',
			title: 'The Referrer-Policy header of the page applies to the requests for scripts',
			spec: `https://w3c.github.io/webappsec-referrer-policy/#referrer-policy-header`,
			headers: { 'referrer-policy': 'no-referrer' },
			html: `<!doctype html>
				<html>
					<head>
						<script src="referer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'referer.js': ({ headers }) => ({ body: `log('${headers.referer ? 'referrer' : 'no referrer'}')` }) },
			expected: ['no referrer'],
		},

		// ---- events and timing ----
		{
			id: 'window-error-listener',
			title: 'Uncaught exceptions in scripts reach the error listeners of window',
			spec: `${HTML}webappapis.html#report-an-exception`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('error', (event) => log('error event:', event.error.message));
						</script>
						<script>
							throw new Error('boom');
						</script>
					</body>
				</html>`,
			expected: ['error event: boom'],
		},
		{
			id: 'window-unhandledrejection-listener',
			title: 'Promises that reject without a handler reach the unhandledrejection listeners of window',
			spec: `${HTML}webappapis.html#unhandled-promise-rejections`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('unhandledrejection', (event) => {
								log('unhandledrejection event:', event.reason.message);
							});
							Promise.reject(new Error('boom'));
						</script>
					</body>
				</html>`,
			expected: ['unhandledrejection event: boom'],
		},
		{
			id: 'before-after-script-execute',
			title: "The beforescriptexecute and afterscriptexecute events don't exist (anymore)",
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('beforescriptexecute', () => log('beforescriptexecute'), true);
							document.addEventListener('afterscriptexecute', () => log('afterscriptexecute'), true);
						</script>
					</head>
					<body>
						<script>
							log('inline');
						</script>
						<script src="a.js"></script>
					</body>
				</html>`,
			files: { 'a.js': `log('external')` },
			expected: ['inline', 'external'],
		},
		{
			id: 'readystate-dcl-load-order',
			title: 'readyState changes to interactive before the defer scripts, and to complete before load',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							log(document.readyState);
							document.addEventListener('readystatechange', () => log('readystatechange', document.readyState));
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded', document.readyState));
							window.addEventListener('load', () => log('load', document.readyState));
						</script>
						<script defer src="defer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'defer.js': { body: `log('defer', document.readyState)`, delay: 150 } },
			expected: [
				'loading',
				'readystatechange interactive',
				'defer interactive',
				'DOMContentLoaded interactive',
				'readystatechange complete',
				'load complete',
			],
		},
		{
			id: 'load-event-target',
			title: 'The load event of window has the document as its target',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('load', (event) => {
								log('target is document:', event.target === document);
								log('currentTarget is window:', event.currentTarget === window);
							});
						</script>
					</body>
				</html>`,
			expected: ['target is document: true', 'currentTarget is window: true'],
		},
		{
			id: 'pageshow-after-load',
			title: 'pageshow fires after the defer scripts and the load event',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							window.addEventListener('pageshow', () => log('pageshow'));
							window.addEventListener('load', () => log('load'));
						</script>
						<script defer src="defer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'defer.js': { body: `log('defer')`, delay: 150 } },
			expected: ['defer', 'load', 'pageshow'],
		},
		{
			id: 'load-after-image-events',
			title: "The page's load event comes after the load and error events of its images",
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let count = 0;
							for (let i = 0; i < 20; i++) {
								const image = new Image();
								image.onload = image.onerror = () => count++;
								image.src = (i % 2 ? 'missing' : 'image') + '.svg?' + i;
								document.body.append(image);
							}
							window.addEventListener('load', () => log(count));
						</script>
					</body>
				</html>`,
			files: { 'image.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' },
			expected: ['20'],
		},
		{
			id: 'load-waits-for-async',
			title: "The load event waits for async scripts, and DOMContentLoaded doesn't",
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
						<script async src="async.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'async.js': { body: `log('async')`, delay: 300 } },
			expected: ['DOMContentLoaded', 'async', 'load'],
		},
		{
			id: 'load-waits-for-async-module',
			title: 'The load event waits for async modules and their imports',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
						<script type="module" async>
							import './dependency.js';
							log('async module');
						</script>
					</head>
					<body></body>
				</html>`,
			files: { 'dependency.js': { body: `log('dependency')`, delay: 300 } },
			expected: ['DOMContentLoaded', 'dependency', 'async module', 'load'],
		},
		{
			id: 'load-waits-for-dynamic-script',
			title: 'The load event waits for external scripts that a script inserted',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
							const script = document.createElement('script');
							script.src = 'dynamic.js';
							document.body.append(script);
						</script>
					</body>
				</html>`,
			files: { 'dynamic.js': { body: `log('dynamic')`, delay: 300 } },
			expected: ['DOMContentLoaded', 'dynamic', 'load'],
		},
		{
			id: 'load-waits-for-failed-script',
			title: 'The load event waits until an async script failed to load',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							document.addEventListener('error', (event) => log('error event on', event.target.id), true);
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							window.addEventListener('load', () => log('load'));
						</script>
						<script id="async" async src="404.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { '404.js': { body: '', status: 404, delay: 300 } },
			expected: ['DOMContentLoaded', 'error event on async', 'load'],
		},
		{
			id: 'load-waits-for-later-elements',
			title: 'The load event waits for images and iframes that scripts add or start loading before it',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							for (const type of ['load', 'error']) {
								document.addEventListener(type, (event) => event.target.id && log(event.target.id), true);
							}
							window.addEventListener('load', () => log('load'));
						</script>
						<script async src="async.js"></script>
					</head>
					<body>
						<iframe></iframe>
						<script>
							Object.assign(document.querySelector('iframe'), { id: 'frame', src: 'frame.html' });
						</script>
					</body>
				</html>`,
			files: {
				'async.js': {
					body: `document.body.insertAdjacentHTML('beforeend', '<img id="image" src="image.svg">');`,
					delay: 100,
				},
				'image.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', delay: 700 },
				'frame.html': { body: '<p>frame</p>', delay: 400 },
			},
			expected: ['frame', 'image', 'load'],
		},
		{
			id: 'load-waits-for-image-without-parent',
			title: 'The load event waits for an image that a script loads without inserting it',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							const image = new Image();
							image.onload = () => log('image');
							image.src = 'image.svg';
							window.addEventListener('load', () => log('load'));
						</script>
					</body>
				</html>`,
			files: { 'image.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', delay: 300 } },
			expected: ['image', 'load'],
		},
		{
			id: 'load-waits-for-image-in-shadow-root',
			title: 'The load event waits for an image in a shadow root',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<body>
						<div id="host"></div>
						<script>
							const image = document.createElement('img');
							image.onload = () => log('image');
							image.src = 'image.svg';
							document.getElementById('host').attachShadow({ mode: 'open' }).append(image);
							window.addEventListener('load', () => log('load'));
						</script>
					</body>
				</html>`,
			files: { 'image.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', delay: 300 } },
			expected: ['image', 'load'],
		},
		{
			id: 'load-after-abandoned-elements',
			title: "The load event doesn't wait for images and stylesheets that a script removes or stops loading",
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<body>
						<img src="slow.svg?1" />
						<div><template shadowrootmode="open"><link rel="stylesheet" href="slow.css" /></template></div>
						<script>
							const start = performance.now();
							document.querySelector('img').removeAttribute('src');
							document.querySelector('div').remove();
							window.addEventListener('load', () => log(performance.now() - start < 1000 ? 'in time' : 'too late'));
						</script>
					</body>
				</html>`,
			files: { 'slow.svg': { body: '', delay: 2000 }, 'slow.css': { body: '', delay: 2000 } },
			expected: ['in time'],
		},
		{
			id: 'load-after-stopped-events',
			title: 'The load event comes, although the page stops all load and error events of its elements',
			spec: `${HTML}parsing.html#delay-the-load-event`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							for (const type of ['load', 'error']) {
								window.addEventListener(type, (event) => event.target !== document && event.stopImmediatePropagation(), true);
							}
							window.addEventListener('load', () => log('load'));
						</script>
						<link rel="stylesheet" href="style.css" />
						<link rel="stylesheet" href="missing.css" />
					</head>
					<body>
						<img src="missing.svg" />
						<script>
							log('script');
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '', delay: 100 }, 'missing.svg': { body: '', status: 404, delay: 200 } },
			expected: ['script', 'load'],
		},
		{
			id: 'load-with-image-loop',
			title: 'An image whose load handler loads the next image holds back the load event, if it does so while loading',
			spec: `${HTML}images.html#update-the-image-data`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let count = 0;
							window.addEventListener('load', () => log('load', count));
							function next(image) {
								if (++count < 4) image.src = 'image.svg?' + count;
								else log('last image');
							}
						</script>
						<img src="image.svg?0" onload="next(this)" />
					</body>
				</html>`,
			files: { 'image.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', delay: 100 } },
			expected: ['last image', 'load 4'],
			// WebKit waits only for the first image
			native: { webkit: ['load 1', 'last image'] },
		},
		{
			id: 'stylesheet-blocks-script',
			title: 'An inline script waits for the stylesheets before it, so it sees their styles',
			spec: `${HTML}scripting.html#script-processing-style-delayed`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="style.css" />
					</head>
					<body>
						<div id="box"></div>
						<script>
							log(document.getElementById('box').offsetWidth === 123 ? 'styled' : 'without styles');
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '#box { width: 123px; }', delay: 400 } },
			expected: ['styled'],
		},
		{
			id: 'stylesheet-error',
			title: 'Scripts and the load event wait for a stylesheet that fails to load, but only until it fails',
			spec: `${HTML}semantics.html#link-type-stylesheet`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="missing.css" />
						<link rel="stylesheet" href="slow-missing.css" />
						<style>
							@import 'missing-import.css';
						</style>
						<script>
							window.addEventListener('load', () => log('load'));
							log('inline');
						</script>
						<script defer src="defer.js"></script>
					</head>
					<body></body>
				</html>`,
			files: {
				'missing.css': { body: '', status: 404 },
				'slow-missing.css': { body: '', status: 404, delay: 300 },
				'missing-import.css': { body: '', status: 404 },
				'defer.js': `log('defer');`,
			},
			expected: ['inline', 'defer', 'load'],
		},
		{
			id: 'stylesheet-error-dynamic',
			title: 'The load event does not wait for a stylesheet that a script inserted, and that failed to load already',
			spec: `${HTML}semantics.html#link-type-stylesheet`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('load', () => log('load'));
							const link = document.createElement('link');
							link.rel = 'stylesheet';
							link.href = 'missing.css';
							link.onerror = () => log('error');
							document.head.append(link);
						</script>
						<script src="slow.js"></script>
					</body>
				</html>`,
			files: { 'missing.css': { body: '', status: 404 }, 'slow.js': { body: `log('slow')`, delay: 400 } },
			expected: ['error', 'slow', 'load'],
		},
		{
			id: 'stylesheet-blocks-defer-script',
			title: 'A defer script waits for the stylesheets of the page',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="style.css" />
						<script defer src="defer.js"></script>
					</head>
					<body>
						<div id="box"></div>
					</body>
				</html>`,
			files: {
				'style.css': { body: '#box { width: 123px; }', delay: 400 },
				'defer.js': `log(document.getElementById('box').offsetWidth === 123 ? 'styled' : 'without styles')`,
			},
			expected: ['styled'],
			// WebKit makes only parser-blocking scripts wait for stylesheets
			native: { webkit: ['without styles'] },
		},
		{
			id: 'stylesheet-does-not-block-async-script',
			title: "An async script doesn't wait for the stylesheets before it",
			spec: `${HTML}semantics.html#has-a-style-sheet-that-is-blocking-scripts`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="style.css" />
						<script async src="async.js"></script>
					</head>
					<body>
						<p id="after"></p>
						<script>
							log('inline');
						</script>
					</body>
				</html>`,
			files: {
				'style.css': { body: '', delay: 500 },
				'async.js': { body: `log('async', !!document.getElementById('after'))`, delay: 100 },
			},
			expected: ['async true', 'inline'],
			// Firefox and WebKit hold async scripts back while a stylesheet blocks the parser
			native: { firefox: ['inline', 'async true'], webkit: ['inline', 'async true'] },
		},
		{
			id: 'stylesheet-for-other-media',
			title: "A script doesn't wait for a stylesheet whose media query doesn't match",
			spec: `${HTML}semantics.html#has-a-style-sheet-that-is-blocking-scripts`,
			html: `<!doctype html>
				<html>
					<head>
						<link id="print" rel="stylesheet" media="print" href="style.css" />
					</head>
					<body>
						<script>
							log('stylesheet loaded:', document.getElementById('print').sheet !== null);
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '', delay: 1200 } },
			expected: ['stylesheet loaded: false'],
		},
		{
			id: 'style-import-blocks-script',
			title: 'An inline script waits for the stylesheets that a style element before it imports',
			spec: `${HTML}semantics.html#has-a-style-sheet-that-is-blocking-scripts`,
			html: `<!doctype html>
				<html>
					<head>
						<style>
							@import 'style.css';
						</style>
					</head>
					<body>
						<div id="box"></div>
						<script>
							log(document.getElementById('box').offsetWidth === 123 ? 'styled' : 'without styles');
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '#box { width: 123px; }', delay: 400 } },
			expected: ['styled'],
		},
		{
			id: 'style-import-not-loaded',
			title: "A script doesn't wait for imports that the browser doesn't load",
			spec: 'https://drafts.csswg.org/css-cascade-5/#conditional-import',
			html: `<!doctype html>
				<html>
					<head>
						<style>
							@import 'style.css' supports(not (display: block));
							@import 'style.css';
						</style>
					</head>
					<body>
						<div id="box"></div>
						<script>
							log(document.getElementById('box').offsetWidth === 123 ? 'styled' : 'without styles');
							window.addEventListener('load', () => log('window'));
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '#box { width: 123px; }', delay: 200 } },
			expected: ['styled', 'window'],
		},
		{
			id: 'style-import-delays-window-load',
			title: "The page's load event waits for the stylesheets that a style element imports",
			spec: `${HTML}semantics.html#the-style-element`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.addEventListener('load', () => log('window'));
							const style = document.createElement('style');
							style.textContent = "@import 'style.css';";
							style.onload = () => log('style');
							document.head.append(style);
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '', delay: 300 } },
			expected: ['style', 'window'],
		},
		{
			id: 'stylesheet-disabled',
			title: "A disabled stylesheet isn't loaded, and doesn't block the scripts after it",
			spec: `${HTML}semantics.html#attr-link-disabled`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="style.css" disabled />
					</head>
					<body>
						<script>
							log('ran');
						</script>
					</body>
				</html>`,
			files: { 'style.css': '' },
			expected: ['ran'],
		},
		{
			id: 'stylesheet-without-href',
			title: "A stylesheet link without href loads nothing, and doesn't block the scripts after it",
			spec: `${HTML}semantics.html#default-fetch-and-process-the-linked-resource`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" />
					</head>
					<body>
						<script>
							log('ran');
						</script>
					</body>
				</html>`,
			expected: ['ran'],
		},
		{
			id: 'stylesheet-with-invalid-url',
			title: "A stylesheet with an invalid URL loads nothing, and doesn't block the scripts after it",
			spec: `${HTML}semantics.html#default-fetch-and-process-the-linked-resource`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="https://{{ cdn }}/style.css" />
						<link rel="stylesheet" href="//" />
					</head>
					<body>
						<script>
							log('ran');
							window.addEventListener('load', () => log('load'));
						</script>
					</body>
				</html>`,
			expected: ['ran', 'load'],
		},
		{
			id: 'stylesheet-applied-on-load',
			title: 'A stylesheet for print that its load handler turns on holds back the load event, but no script',
			spec: `${HTML}links.html#link-type-stylesheet`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" media="print" href="style.css" onload="
							this.onload = null;
							this.media = 'all';
							log('stylesheet');
						" />
					</head>
					<body>
						<div id="box"></div>
						<script>
							log('script');
							window.addEventListener('load', () => log('load', document.getElementById('box').offsetWidth));
						</script>
					</body>
				</html>`,
			files: { 'style.css': { body: '#box { width: 123px; }', delay: 300 } },
			expected: ['script', 'stylesheet', 'load 123'],
		},
		{
			id: 'blocking-render-attribute',
			title: "The page isn't rendered before the scripts in its head with blocking=render have run",
			spec: `${HTML}urls-and-fetching.html#blocking-attributes`,
			html: `<!doctype html>
				<html>
					<head>
						<script async blocking="render" src="async.js"></script>
					</head>
					<body>
						<script>
							requestAnimationFrame(() => log('first frame'));
						</script>
					</body>
				</html>`,
			files: { 'async.js': { body: `log('async')`, delay: 400 } },
			expected: ['async', 'first frame'],
			// Firefox 159 has no blocking attribute on scripts
			native: { firefox: 'unsupported' },
		},
		{
			id: 'blocking-render-head-script',
			title: "The page isn't rendered before the parser-blocking scripts in its head have run",
			spec: `${HTML}urls-and-fetching.html#blocking-attributes`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							requestAnimationFrame(() => log('first frame'));
						</script>
						<script src="blocking.js"></script>
					</head>
					<body></body>
				</html>`,
			files: { 'blocking.js': { body: `log('blocking')`, delay: 400 } },
			expected: ['blocking', 'first frame'],
		},
		{
			id: 'window-stop-during-parse',
			title: 'window.stop() ends parsing, so the scripts after it never run',
			spec: `${HTML}nav-history-apis.html#dom-window-stop`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							log('stop');
							window.stop();
						</script>
						<script>
							log('next');
						</script>
					</body>
				</html>`,
			expected: ['stop'],
		},
		{
			id: 'window-stop-in-external-script',
			title: 'window.stop() in an external script ends parsing, so the scripts after it never run',
			spec: `${HTML}nav-history-apis.html#dom-window-stop`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="stop.js"></script>
						<script>
							log('next');
						</script>
						<script src="external.js"></script>
						<script defer src="deferred.js"></script>
					</body>
				</html>`,
			files: {
				'stop.js': `log('stop'); window.stop();`,
				'external.js': `log('external');`,
				'deferred.js': `log('deferred');`,
			},
			expected: ['stop'],
		},
	],
	untested: [
		{
			id: 'fetchpriority-attribute',
			title: 'The fetchpriority attribute sets the priority of the request for a script',
			spec: `${HTML}scripting.html#attr-script-fetchpriority`,
			reason: 'The priority is only visible in developer tools and in HTTP/2 or HTTP/3 requests, which need https.',
			prediction: "Works: the copy of the script that loads in the fragment's realm has the same attributes.",
		},
	],
};
