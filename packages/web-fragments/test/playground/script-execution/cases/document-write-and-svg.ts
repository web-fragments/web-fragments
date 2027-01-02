import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { CaseGroup } from '../types';

// cspell:ignore nullundefined

const HTML = 'https://html.spec.whatwg.org/multipage/';
const DOM = 'https://dom.spec.whatwg.org/';
const SVG = 'https://svgwg.org/svg2-draft/';
const TRUSTED_TYPES = 'https://w3c.github.io/trusted-types/dist/spec/';

const requireTrustedTypes = { 'content-security-policy': `require-trusted-types-for 'script'` };

export const documentWrite: CaseGroup = {
	group: 'document.write()',
	cases: [
		{
			id: 'write-inline',
			title: 'document.write() during parsing inserts its markup right after the running script, before it returns',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script>
				document.write('<b id="written">B</b>');
				log(document.getElementById('written')?.textContent);
			</script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			expected: ['B', 'A B C'],
		},
		{
			id: 'write-later-scripts',
			title: 'document.write() during parsing does not affect the later scripts and events of the page',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			window.addEventListener('load', () => log('load'));
			document.write('<p>written</p>');
		</script>
		<script src="external.js"></script>
		<script>
			log('inline');
		</script>
	</body>
</html>`,
			files: { 'external.js': `log('external');` },
			expected: ['external', 'inline', 'DOMContentLoaded', 'load'],
		},
		{
			id: 'write-inline-script',
			title: 'An inline script written during parsing runs before document.write() returns',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			log('before');
			document.write('<script>log("written")<\\/script>');
			log('after');
		</script>
	</body>
</html>`,
			expected: ['before', 'written', 'after'],
		},
		{
			id: 'write-inline-script-current-script',
			title: 'document.currentScript is the written script while it runs, and the outer script again after it',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script id="outer">
			document.write('<script id="written">log(document.currentScript?.id)<\\/script>');
			log(document.currentScript?.id);
		</script>
	</body>
</html>`,
			expected: ['written', 'outer'],
		},
		{
			id: 'write-nested',
			title: 'A written script can write too, and its markup goes before the rest of the outer markup',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			<script>
				document.write('1 <script>log("written"); document.write("2")<\\/script> 3');
				log(document.querySelector('p').innerText);
			</script>
		</p>
	</body>
</html>`,
			expected: ['written', '1 2 3'],
		},
		{
			// The spec lets browsers refuse to run such scripts, for example on slow networks. None does that here.
			id: 'write-external-script',
			title: 'A written external script does not block document.write(), but blocks the markup after it',
			spec: `${HTML}scripting.html#pending-parsing-blocking-script`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			document.write('<script src="external.js"><\\/script><script>log("written inline")<\\/script>');
			log('end of the outer script');
		</script>
		<script>
			log('next script of the page');
		</script>
	</body>
</html>`,
			files: { 'external.js': { body: `log('written external');`, delay: 150 } },
			expected: [
				'end of the outer script',
				'written external',
				'written inline',
				'next script of the page',
				'DOMContentLoaded',
			],
		},
		{
			id: 'write-after-external-script',
			title: 'Markup written after a written external script is parsed only once that script has run',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const isParsed = () => !!document.getElementById('late');
			document.write('<script src="external.js"><\\/script>');
			document.write('<b id="late"></b>');
			log('outer script', isParsed());
		</script>
		<script>
			log('next script', isParsed());
		</script>
	</body>
</html>`,
			files: { 'external.js': { body: `log('external script', isParsed());`, delay: 100 } },
			expected: ['outer script false', 'external script false', 'next script true'],
		},
		{
			id: 'write-external-chain',
			title: 'Written external scripts can write further external scripts, each at its own position',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			<script>
				document.write('<script src="first.js"><\\/script> 4');
			</script>
			5
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: {
				'first.js': {
					body: `log('first');\ndocument.write('1 <script src="second.js"></script> 3');`,
					delay: 100,
				},
				'second.js': { body: `log('second');\ndocument.write('2');`, delay: 100 },
			},
			expected: ['first', 'second', '1 2 3 4 5'],
		},
		{
			id: 'write-defer-async-module',
			title: 'Written defer, module and async scripts are scheduled like the ones in the html',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			window.addEventListener('load', () => log('load'));
			document.write('<script async src="async.js"><\\/script>');
			document.write('<script defer src="defer.js"><\\/script>');
			document.write('<script type="module">log("module")<\\/script>');
		</script>
		<script>
			log('next script of the page');
		</script>
	</body>
</html>`,
			files: { 'async.js': { body: `log('async');`, delay: 400 }, 'defer.js': `log('defer');` },
			expected: ['next script of the page', 'defer', 'module', 'DOMContentLoaded', 'async', 'load'],
		},
		{
			id: 'write-split-script',
			title: 'A script written in several pieces runs once its end tag is complete',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<scr');
			document.write('ipt>log("written")</scr');
			log('before the end tag');
			document.write('ipt>');
			log('after the end tag');
		</script>
	</body>
</html>`,
			expected: ['before the end tag', 'written', 'after the end tag'],
		},
		{
			id: 'write-partial-tag',
			title: 'A tag that document.write() leaves open is completed by the html after the script',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<b title="');
		</script>from the page">text</b>
		<script>
			const b = document.querySelector('b');
			log(b?.title);
			log(b?.textContent);
		</script>
	</body>
</html>`,
			expected: ['from the page', 'text'],
		},
		{
			id: 'write-comment-start',
			title: 'A comment that document.write() opens hides the markup and scripts of the page up to its end',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<!--');
		</script>
		<b>hidden</b>
		<script>
			log('BAD: a script in the comment ran');
		</script>
		-->
		<script>
			log(document.querySelector('b'));
		</script>
	</body>
</html>`,
			expected: ['null'],
		},
		{
			id: 'write-table-row',
			title: 'Table rows written inside a table are parsed as its rows',
			spec: `${HTML}parsing.html#script-nesting-level`,
			html: `<!doctype html>
<html>
	<body>
		<table>
			<script>
				document.write('<tr><td id="cell">cell</td></tr>');
			</script>
		</table>
		<script>
			const parents = [];
			for (let e = document.getElementById('cell'); e && e.localName !== 'table'; e = e.parentElement) {
				parents.push(e.localName);
			}
			log(parents.join(' '));
		</script>
	</body>
</html>`,
			expected: ['td tr tbody'],
		},
		{
			id: 'write-container-tags',
			title: 'Written tags can close an element of the page, and open the one that the next markup goes into',
			spec: `${HTML}parsing.html#script-nesting-level`,
			html: `<!doctype html>
<html>
	<body>
		<div id="from-page">
			<script>
				document.write('</div><div id="written">');
			</script>
			<b></b>
		</div>
		<script>
			log(document.querySelector('b').parentElement.id);
		</script>
	</body>
</html>`,
			expected: ['written'],
		},
		{
			id: 'write-body-start-tag',
			title: 'A written body tag adds its attributes to the body of the page',
			spec: `${HTML}parsing.html#parsing-main-inbody`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<body class="written">');
			log(document.body.className);
		</script>
	</body>
</html>`,
			expected: ['written'],
		},
		{
			id: 'write-body-end-tag',
			title: 'Written body and html end tags do not end the page',
			spec: `${HTML}parsing.html#parsing-main-afterbody`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('</body></html>');
		</script>
		<p>after</p>
		<script>
			log(document.querySelector('p').parentElement === document.body);
		</script>
	</body>
</html>`,
			expected: ['true'],
		},
		{
			id: 'write-from-external-script',
			title: 'document.write() from a parser-blocking external script inserts right after that script',
			spec: `${HTML}parsing.html#insertion-point`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script src="external.js"></script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: {
				'external.js': `document.write('<b id="written">B</b>');
log(document.getElementById('written')?.textContent);`,
			},
			expected: ['B', 'A B C'],
		},
		{
			id: 'write-from-last-script',
			title: 'A script at the very end of the HTML can call document.write() more than once',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script src="slow.js"></script>
		<script>
			document.write('<p id="first">1</p>');
			document.write('<p id="second">2</p>');
			log(document.getElementById('first')?.textContent, document.getElementById('second')?.textContent);
		</script>`,
			files: { 'slow.js': { body: '', delay: 100 } },
			expected: ['1 2'],
		},
		{
			id: 'write-from-written-external-script',
			title: 'An external script that was written during parsing sees what it writes itself',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<script src="written.js"><\\/script><p id="after"></p>');
		</script>
	</body>
</html>`,
			files: {
				'written.js': `document.write('<p id="written">1</p>');
					log(document.getElementById('written')?.textContent, document.getElementById('after'));`,
			},
			expected: ['1 null'],
		},
		{
			id: 'write-into-picture',
			title: 'A script in a picture element sees the image that it writes',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<picture><!--flush-->
			<script>
				document.write('<img alt="1">');
				log(document.querySelectorAll('picture > img').length);
			</script>
		</picture>
	</body>
</html>`,
			expected: ['1'],
		},
		{
			id: 'write-after-moving-script',
			title: 'document.write() inserts after the script, also when the script has moved, removed or followed itself',
			spec: `${HTML}parsing.html#insertion-point`,
			html: `<!doctype html>
<html>
	<body>
		<p>1<script>
			document.currentScript.remove();
			document.write('2');
		</script>3</p>
		<p>4<script>
			document.currentScript.after('6');
			document.write('5');
		</script>7</p>
		<p>8<script>
			document.body.prepend(document.currentScript);
			document.write('9');
		</script></p>
		<script>
			log([...document.querySelectorAll('p')].map((element) => element.innerText).join(' '));
		</script>
	</body>
</html>`,
			expected: ['123 4657 89'],
		},
		{
			id: 'write-values-that-are-not-strings',
			title: 'document.write() turns null and undefined into text',
			spec: `${HTML}dynamic-markup-insertion.html#document.write()`,
			html: `<!doctype html>
<html>
	<body>
		<p><script>document.write(null, undefined, 1, { toString: () => '<b>object</b>' });</script></p>
		<script>
			log(document.querySelector('p').innerText, document.querySelectorAll('b').length);
		</script>
	</body>
</html>`,
			expected: ['nullundefined1object 1'],
		},
		{
			id: 'write-from-async-defer-module',
			title: 'document.write() from async, defer and module scripts is ignored',
			spec: `${HTML}dynamic-markup-insertion.html#ignore-destructive-writes-counter`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script async src="async.js"></script>
			<script defer src="defer.js"></script>
			<script type="module">
				document.write('BAD');
				log('module');
			</script>
			B
		</p>
	</body>
</html>`,
			files: {
				'async.js': {
					body: `document.write('BAD');\nlog('async');\nlog(document.querySelector('p')?.innerText);`,
					delay: 400,
				},
				'defer.js': `document.write('BAD');\nlog('defer');`,
			},
			expected: ['defer', 'module', 'async', 'A B'],
		},
		{
			id: 'write-module-after-await',
			title: 'document.write() from a module replaces the page once the module has awaited something',
			spec: `${HTML}dynamic-markup-insertion.html#ignore-destructive-writes-counter`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script type="module">
			await new Promise((resolve) => window.addEventListener('load', () => setTimeout(resolve)));
			document.write('<p>new</p>');
			log(document.body.innerText.trim());
		</script>
	</body>
</html>`,
			expected: ['new'],
		},
		{
			id: 'write-from-dynamic-external-script',
			title: 'document.write() from an external script that a script inserted is ignored',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<p>A</p>
		<script>
			const script = document.createElement('script');
			script.src = 'external.js';
			document.querySelector('p').append(script);
		</script>
	</body>
</html>`,
			files: {
				'external.js': {
					body: `document.write('BAD');\nlog('external');\nlog(document.querySelector('p')?.innerText);`,
					delay: 200,
				},
			},
			expected: ['external', 'A'],
		},
		{
			id: 'write-from-dynamic-inline-script',
			title: 'document.write() from a dynamic inline script inserts after the parser-inserted script that runs it',
			spec: `${HTML}parsing.html#insertion-point`,
			html: `<!doctype html>
<html>
	<head></head>
	<body>
		<p>
			A
			<script>
				const script = document.createElement('script');
				script.text = 'document.write("B")';
				document.head.append(script);
				log(document.querySelector('p').innerText);
			</script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			expected: ['A B', 'A B C'],
		},
		{
			id: 'write-from-dynamic-inline-script-in-external',
			title: 'document.write() from a dynamic inline script also inserts if an external script of the page runs it',
			spec: `${HTML}parsing.html#insertion-point`,
			html: `<!doctype html>
<html>
	<head></head>
	<body>
		<p>
			A
			<script src="external.js"></script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: {
				'external.js': `const script = document.createElement('script');
script.text = 'document.write("B")';
document.head.append(script);
log(document.querySelector('p').innerText);`,
			},
			expected: ['A B', 'A B C'],
		},
		{
			id: 'write-from-script-onload',
			title: 'document.write() from the onload attribute of an external script inserts right after that script',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script src="external.js" onload="log('onload'); document.write('B')"></script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: { 'external.js': `log('external');` },
			expected: ['external', 'onload', 'A B C'],
		},
		{
			id: 'write-from-script-onerror',
			title: 'document.write() from the onerror attribute of an external script inserts right after that script',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script src="missing.js" onerror="log('onerror'); document.write('B')"></script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: { 'missing.js': { body: 'not found', status: 404 } },
			expected: ['onerror', 'A B C'],
		},
		{
			id: 'write-from-script-load-listener',
			title: 'document.write() from a load listener of an external script inserts right after that script',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script src="external.js"></script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: {
				'external.js': `document.currentScript.addEventListener('load', () => {
	log('load');
	document.write('B');
});`,
			},
			expected: ['load', 'A B C'],
		},
		{
			id: 'write-from-microtask',
			title: 'document.write() from a microtask of a parser-inserted script inserts right after that script',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script>
				queueMicrotask(() => document.write('B'));
			</script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			expected: ['A B C'],
		},
		{
			id: 'write-from-loaded-script-later',
			title: 'A load handler and a promise callback of an external script that is loaded already can still write',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<script src="slow.js"></script>
		<p>
			A
			<script src="handler.js" onload="add('B')"></script>
			<script src="microtask.js"></script>
			D
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			files: {
				'slow.js': {
					body: `function add(text) {
	document.write('<b id="' + text + '">' + text + '</b>');
	log(text, !!document.getElementById(text));
}`,
					delay: 200,
				},
				'handler.js': '',
				'microtask.js': `Promise.resolve().then(() => add('C'));`,
			},
			expected: ['B true', 'C true', 'A B C D'],
		},
		{
			id: 'write-script-after-stylesheet',
			title: 'An inline script written after a stylesheet runs before document.write() returns, without the stylesheet',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.write('<link rel="stylesheet" href="slow.css"><script>log("written")<\\/script>');
			log('end of the outer script');
		</script>
		<script>
			log('next script of the page');
		</script>
	</body>
</html>`,
			files: { 'slow.css': { body: 'p { color: red; }', delay: 150 } },
			expected: ['written', 'end of the outer script', 'next script of the page'],
			// Chromium also lets a script that another script wrote wait for the stylesheet.
			native: { chromium: ['end of the outer script', 'written', 'next script of the page'] },
		},
		{
			id: 'write-element-after-stylesheet',
			title: 'An element written after a stylesheet is in the page when document.write() returns',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			document.write('<link rel="stylesheet" href="slow.css"><meta name="written">');
			log(document.querySelectorAll('meta[name=written]').length);
		</script>
	</head>
	<body>
		<script>
			log(document.querySelectorAll('meta[name=written]').length);
		</script>
	</body>
</html>`,
			files: { 'slow.css': { body: 'p { color: red; }', delay: 150 } },
			expected: ['1', '1'],
		},
		{
			id: 'write-writeln',
			title: 'document.writeln() joins its arguments and adds a line feed',
			spec: `${HTML}dynamic-markup-insertion.html#dom-document-writeln`,
			html: `<!doctype html>
<html>
	<body>
		<pre><script>
			document.writeln('a', 'b');
			document.writeln('c');
		</script></pre>
		<script>
			log(JSON.stringify(document.querySelector('pre').lastChild.data));
		</script>
	</body>
</html>`,
			expected: ['"ab\\nc\\n"'],
		},
		{
			id: 'write-open-during-parse',
			title: 'document.open() and document.close() do nothing while a script of the page runs during parsing',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>
			A
			<script>
				document.close();
				log(document.open() === document);
				document.write('B');
			</script>
			C
		</p>
		<script>
			log(document.querySelector('p').innerText);
		</script>
	</body>
</html>`,
			expected: ['true', 'A B C'],
		},
		{
			id: 'write-close-during-parse-loads-once',
			title: 'document.write() and document.close() late during parsing do not load the page again',
			spec: `${HTML}dynamic-markup-insertion.html#dom-document-close`,
			html: `<!doctype html>
<html>
	<body>
		<script src="slow.js"></script>
		<script>
			sessionStorage.count = Number(sessionStorage.count ?? 0) + 1;
			window.addEventListener('load', () => log('load', sessionStorage.count));
			document.write('<p>written</p>');
			document.close();
			log(document.querySelector('p')?.innerText);
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('slow');`, delay: 300 } },
			expected: ['slow', 'written', 'load 1'],
			settle: 600,
		},
		{
			id: 'write-close-after-load',
			title: 'document.close() after a write that replaced the page fires load again, without a navigation',
			spec: `${HTML}document-lifecycle.html#completely-finish-loading`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			sessionStorage.count = Number(sessionStorage.count ?? 0) + 1;
			log('run', sessionStorage.count);
			window.addEventListener('load', () => {
				log('first load');
				setTimeout(() => {
					document.open();
					window.addEventListener('load', () => log('second load', document.readyState));
					document.write('<p>new</p>');
					document.close();
				});
			});
		</script>
	</body>
</html>`,
			expected: ['run 1', 'first load', 'second load complete'],
			settle: 600,
		},
		{
			id: 'write-from-timer-during-parse',
			title: 'document.write() from a timer while the parser waits for a script replaces the page and stops its parser',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script>
			setTimeout(() => {
				document.write('<p>new</p>');
				log(document.body.innerText.trim());
			}, 100);
		</script>
		<script src="slow.js"></script>
		<script>
			log('BAD: the rest of the page was parsed');
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('BAD: the pending script ran');`, delay: 400 } },
			expected: ['new'],
			settle: 800,
		},
		{
			id: 'write-after-load',
			title: 'document.write() after load replaces the content of the page, but keeps its global scope',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script>
			var fromOldPage = 'still there';
			window.addEventListener('load', () => {
				setTimeout(() => {
					document.write('<p>new</p><script>log(window.fromOldPage)<\\/script>');
					log(document.body.innerText.trim());
					log(document.readyState);
				});
			});
		</script>
	</body>
</html>`,
			expected: ['still there', 'new', 'loading'],
		},
		{
			id: 'write-after-load-from-click',
			title: 'document.write() from an event listener after load replaces the content of the page',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<button>old</button>
		<script>
			const button = document.querySelector('button');
			button.addEventListener('click', () => {
				document.write('<p>new</p>');
				log(document.body.innerText.trim());
			});
			window.addEventListener('load', () => setTimeout(() => button.click()));
		</script>
	</body>
</html>`,
			expected: ['new'],
		},
		{
			id: 'write-after-load-from-dynamic-inline-script',
			title: 'document.write() from an inline script inserted after load replaces the content of the page',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script>
			window.addEventListener('load', () => {
				setTimeout(() => {
					const script = document.createElement('script');
					script.text = 'document.write("<p>new</p>")';
					document.body.append(script);
					log(document.body.innerText.trim());
				});
			});
		</script>
	</body>
</html>`,
			expected: ['new'],
		},
		{
			id: 'write-after-load-then-append-script',
			title: 'Scripts still run when they are inserted into a page that document.write() replaced',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('load', () => {
				setTimeout(() => {
					document.write('<p>new</p>');
					const script = document.createElement('script');
					script.text = 'log("appended")';
					document.body.append(script);
					log('after');
				});
			});
		</script>
	</body>
</html>`,
			expected: ['appended', 'after'],
		},
		{
			id: 'write-from-dom-content-loaded',
			title: 'document.write() from a DOMContentLoaded listener replaces the content of the page',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script>
			document.addEventListener('DOMContentLoaded', () => {
				document.write('<p>new</p>');
				log(document.body.innerText.trim());
			});
		</script>
	</body>
</html>`,
			expected: ['new'],
		},
		{
			id: 'write-from-readystate-interactive',
			title: 'document.write() from a readystatechange listener replaces the page once it is interactive',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
<html>
	<body>
		<p>old</p>
		<script>
			document.addEventListener('readystatechange', () => {
				log(document.readyState);
				document.write('<p>new</p>');
				log(document.body.innerText.trim());
			}, { once: true });
		</script>
	</body>
</html>`,
			expected: ['interactive', 'new'],
		},
		{
			id: 'write-open-erases-listeners',
			title:
				'document.open() after load removes the listeners of the window, the document and its nodes, but no timers',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<p></p>
		<script>
			const p = document.querySelector('p');
			window.addEventListener('test', () => log('BAD: window listener'));
			document.addEventListener('test', () => log('BAD: document listener'));
			p.addEventListener('test', () => log('BAD: element listener'));
			window.onmessage = () => log('BAD: window handler');
			document.onclick = () => log('BAD: document handler');
			window.addEventListener('load', () => {
				setTimeout(() => {
					setTimeout(() => log('timer'));
					document.open();
					window.dispatchEvent(new Event('test'));
					window.dispatchEvent(new Event('message'));
					document.dispatchEvent(new Event('test'));
					document.dispatchEvent(new Event('click'));
					p.dispatchEvent(new Event('test'));
				});
			});
		</script>
	</body>
</html>`,
			expected: ['timer'],
		},
		{
			id: 'write-open-with-three-arguments',
			title: 'document.open() with three arguments opens a window, and leaves the page alone',
			spec: `${HTML}dynamic-markup-insertion.html#dom-document-open-window`,
			html: `<!doctype html>
<html>
	<body>
		<p>text</p>
		<script>
			window.addEventListener('load', () => {
				const popup = document.open('about:blank', '', 'width=200,height=200');
				log(popup !== window, popup.window === popup);
				log(document.querySelector('p')?.innerText);
				popup.close();
			});
		</script>
	</body>
</html>`,
			expected: ['true true', 'text'],
		},
		{
			id: 'write-in-custom-element-constructor',
			title:
				'document.open(), write(), writeln() and close() throw in a custom element constructor that the parser runs',
			spec: `${HTML}dynamic-markup-insertion.html#throw-on-dynamic-markup-insertion-counter`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			customElements.define('writes-in-constructor', class extends HTMLElement {
				constructor() {
					super();
					for (const method of ['open', 'write', 'writeln', 'close']) {
						try {
							document[method]();
							log(method, 'did not throw');
						} catch (error) {
							log(method, error.name);
						}
					}
				}
			});
		</script>
		<writes-in-constructor></writes-in-constructor>
	</body>
</html>`,
			expected: [
				'open InvalidStateError',
				'write InvalidStateError',
				'writeln InvalidStateError',
				'close InvalidStateError',
			],
		},
		{
			id: 'write-custom-element',
			title: 'A written custom element is constructed and connected before its children are parsed',
			spec: `${HTML}parsing.html#create-an-element-for-the-token`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			customElements.define('written-element', class extends HTMLElement {
				constructor() {
					super();
					log('constructor');
				}
				connectedCallback() {
					log('connected', this.childNodes.length);
				}
			});
			document.write('<written-element>text</written-element>');
			log('after', document.querySelector('written-element')?.textContent);
		</script>
	</body>
</html>`,
			expected: ['constructor', 'connected 0', 'after text'],
		},
		{
			id: 'write-event-attribute',
			title: 'An event attribute of a written element runs in the global scope of the page',
			spec: `${HTML}webappapis.html#event-handler-content-attributes`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var fromPage = 'global of the page';
			document.write('<button onclick="log(window.fromPage)"></button>');
			document.querySelector('button').click();
		</script>
	</body>
</html>`,
			expected: ['global of the page'],
		},
		{
			id: 'write-during-unload',
			title: 'document.write() from beforeunload and pagehide listeners is ignored',
			spec: `${HTML}document-lifecycle.html#unload-counter`,
			html: `<!doctype html>
<html>
	<body>
		<p>text</p>
		<script>
			if (location.search === '?next') {
				log(sessionStorage.beforeunload);
				log(sessionStorage.pagehide);
			} else {
				for (const type of ['beforeunload', 'pagehide']) {
					window.addEventListener(type, () => {
						document.write('BAD');
						sessionStorage[type] = type + ' ' + document.querySelector('p')?.textContent;
					});
				}
				window.addEventListener('load', () => setTimeout(() => (location.search = '?next')));
			}
		</script>
	</body>
</html>`,
			expected: ['beforeunload text', 'pagehide text'],
		},
		{
			id: 'write-trusted-types',
			title: 'document.write() and writeln() only accept TrustedHTML if the page requires Trusted Types',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const policy = trustedTypes.createPolicy('test', { createHTML: (html) => html });
			for (const method of ['write', 'writeln']) {
				try {
					document[method]('<b>string</b>');
				} catch (error) {
					log(method, error.name);
				}
				document[method](policy.createHTML('<i>trusted</i>'));
			}
			log(document.querySelectorAll('b').length, document.querySelectorAll('i').length);
		</script>
	</body>
</html>`,
			headers: requireTrustedTypes,
			fragmentRealmHeaders: requireTrustedTypes,
			expected: ['write TypeError', 'writeln TypeError', '0 2'],
		},
		{
			id: 'write-child-iframe',
			title: 'A script written into the document of an iframe runs there right away, and its parent is the page',
			spec: `${HTML}dynamic-markup-insertion.html#document-open-steps`,
			html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<script>
			var fromPage = 'the page';
			const child = document.querySelector('iframe').contentDocument;
			child.open();
			child.write('<script>parent.log("parent is", parent.fromPage)<\\/script>');
			child.close();
			log('after');
		</script>
	</body>
</html>`,
			expected: ['parent is the page', 'after'],
		},
		{
			id: 'write-detached-document',
			title: 'Scripts written to a document without a window never run, not even after they move to the page',
			spec: `${DOM}#dom-domimplementation-createhtmldocument`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const detached = document.implementation.createHTMLDocument('');
			detached.write('<p>first</p><script>log("BAD: ran")<\\/script>');
			log(detached.querySelectorAll('p').length);
			detached.write('<p>second</p>');
			log(detached.querySelectorAll('p').length);
			const script = detached.querySelector('script');
			document.body.append(document.importNode(script, true));
			document.body.append(script);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['1', '2', 'end'],
		},
		{
			id: 'write-detached-document-template',
			title: 'A script written into a template of a document without a window runs when it is inserted into the page',
			spec: `${DOM}#dom-domimplementation-createhtmldocument`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const detached = document.implementation.createHTMLDocument('');
			detached.write('<template><script>log("ran", document.currentScript?.id)<\\/script></template>');
			const { content } = detached.querySelector('template');
			const imported = document.importNode(content, true);
			imported.firstChild.id = 'imported';
			document.body.append(imported);
			content.firstChild.id = 'adopted';
			document.body.append(content);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['ran imported', 'ran adopted', 'end'],
		},
		{
			id: 'write-writable-dom',
			title: 'Scripts that a page streams into its DOM with the writable-dom library run in order',
			spec: `${DOM}#dom-document-importnode`,
			html: `<!doctype html>
<html>
	<body>
		<main></main>
		<script type="module">
			import writableDom from './writable-dom.mjs';

			const writer = writableDom(document.querySelector('main'));
			writer.write('<script>log("first")<\\/script>');
			writer.write('<script src="external.js"><\\/script>');
			writer.write('<script>log("last")<\\/script>');
			await writer.close();
			log('closed');
		</script>
	</body>
</html>`,
			files: {
				'writable-dom.mjs': readFileSync(
					createRequire(import.meta.url)
						.resolve('writable-dom')
						.replace(/\.js$/, '.mjs'),
					'utf8',
				),
				'external.js': { body: `log('external');`, delay: 100 },
			},
			expected: ['first', 'external', 'last', 'closed'],
		},
	],
	untested: [
		{
			id: 'write-refused-external-script',
			title: 'A browser may refuse to run an external script that document.write() inserted',
			spec: `${HTML}parsing.html#create-an-element-for-the-token`,
			reason:
				'It is up to the browser. Chromium does it for cross-site scripts on 2G connections, which the matrix cannot emulate in all browsers.',
			prediction:
				"Differs: the intervention applies to the main frame only, so the script isn't refused in the iframe of the fragment.",
		},
	],
};

export const svgAndXml: CaseGroup = {
	group: 'SVG, MathML and XML',
	cases: [
		{
			id: 'svg-script-inline',
			title: 'An inline SVG script in the html shares the global scope, and is document.currentScript while it runs',
			spec: `${HTML}parsing.html#scriptForeignEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script id="svg-script">
				var fromSvg = 'global from svg';
				log(document.currentScript?.id);
			</script>
		</svg>
		<script>
			log(window.fromSvg);
		</script>
	</body>
</html>`,
			expected: ['svg-script', 'global from svg'],
		},
		{
			id: 'svg-script-nested',
			title: 'A script inside of an SVG script runs before the outer one, whose code is the text around it',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script>
				log('outer', document.currentScript.id);
				<script id="inner">log(document.currentScript.id);</script>
				log('end of outer');
			</script>
		</svg>
		<script>log('after');</script>
	</body>
</html>`,
			expected: ['inner', 'outer ', 'end of outer', 'after'],
		},
		{
			id: 'svg-script-in-template',
			title: 'An SVG script in a template runs when a clone of the template is inserted',
			spec: `${HTML}scripting.html#template-contents`,
			html: `<!doctype html>
<html>
	<body>
		<template><svg><script>log('ran')</script></svg></template>
		<script>
			const { content } = document.querySelector('template');
			log(content.childNodes.length);
			document.body.append(content.cloneNode(true));
			log('end');
		</script>
	</body>
</html>`,
			expected: ['1', 'ran', 'end'],
		},
		{
			// The parser is paused while an SVG script runs, so whether the markup is parsed inside write() is left open.
			id: 'svg-script-write',
			title: 'document.write() from an inline SVG script inserts SVG elements and scripts after it',
			spec: `${HTML}parsing.html#scriptForeignEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script>
				<![CDATA[ document.write('<g id="written"></g><script>log("written script")</script>'); ]]>
			</script>
			<g id="next"></g>
		</svg>
		<script>
			const written = document.getElementById('written');
			log(written?.namespaceURI);
			log([...document.querySelectorAll('g')].map((g) => g.id).join(' '));
		</script>
	</body>
</html>`,
			expected: ['written script', 'http://www.w3.org/2000/svg', 'written next'],
		},
		{
			id: 'svg-script-write-external',
			title: 'document.write() from an external SVG script inserts SVG elements and scripts after it',
			spec: `${HTML}parsing.html#scriptForeignEndTag`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script href="external.js"></script>
			<g id="next"></g>
		</svg>
		<script>
			const written = document.getElementById('written');
			log(written?.namespaceURI);
			log([...document.querySelectorAll('g')].map((g) => g.id).join(' '));
		</script>
	</body>
</html>`,
			files: {
				'external.js': `document.write('<g id="written"></g><script>log("written script")</script>');`,
			},
			expected: ['written script', 'http://www.w3.org/2000/svg', 'written next'],
		},
		{
			id: 'svg-script-href',
			title: 'External SVG scripts with href or xlink:href block the parser',
			spec: `${SVG}interact.html#ScriptElementHrefAttribute`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script href="href.js"></script>
			<script xlink:href="xlink-href.js"></script>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			files: {
				'href.js': { body: `log('href');`, delay: 200 },
				'xlink-href.js': { body: `log('xlink:href');`, delay: 100 },
			},
			expected: ['href', 'xlink:href', 'next script'],
		},
		{
			id: 'svg-script-self-closing',
			title: 'A self-closing external SVG script is complete, and the markup after it is parsed normally',
			spec: `${HTML}parsing.html#parsing-main-inforeign`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script href="external.js" />
			<g></g>
		</svg>
		<script>
			log('next script', document.querySelector('g')?.parentNode.localName);
		</script>
	</body>
</html>`,
			files: { 'external.js': { body: `log('external');`, delay: 100 } },
			expected: ['external', 'next script svg'],
		},
		{
			id: 'svg-script-without-end-tag',
			title: "An SVG script that another tag ends doesn't run",
			spec: `${HTML}parsing.html#parsing-main-inforeign`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script>
				log('ended by the svg');
			</svg>
		<svg>
			<script>
				log('ended by an html tag');
				<b></b>
			</script>
		</svg>
		<svg>
			<script>
				log('ended by its tag');
				</g>
			</script>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			expected: ['ended by its tag', 'next script'],
		},
		{
			id: 'svg-script-load-error-events',
			title: 'An external SVG script in the html fires load or error',
			spec: `${SVG}interact.html#ScriptElementHrefAttribute`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			for (const type of ['load', 'error']) {
				document.addEventListener(type, ({ target }) => target.localName === 'script' && log(type, target.id), true);
			}
		</script>
		<svg>
			<script id="existing" href="external.js"></script>
			<script id="missing" href="missing.js"></script>
		</svg>
	</body>
</html>`,
			files: { 'external.js': `log('external');`, 'missing.js': { body: 'not found', status: 404 } },
			expected: ['external', 'load existing', 'error missing'],
		},
		{
			id: 'svg-script-href-precedence',
			title: 'An SVG script loads href and not xlink:href if it has both',
			spec: `${SVG}linking.html#XLinkRefAttrs`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script xlink:href="xlink-href.js" href="href.js"></script>
		</svg>
	</body>
</html>`,
			files: { 'href.js': `log('href');`, 'xlink-href.js': `log('BAD: xlink:href');` },
			expected: ['href'],
		},
		{
			id: 'svg-script-src-ignored',
			title: 'An SVG script ignores a src attribute, and runs its text',
			spec: `${SVG}interact.html#ScriptElementHrefAttribute`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script src="external.js">
				log('inline');
			</script>
		</svg>
	</body>
</html>`,
			files: { 'external.js': `log('BAD: external');` },
			expected: ['inline'],
		},
		{
			id: 'svg-script-module',
			title: 'An SVG module script runs after parsing and before DOMContentLoaded',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
		</script>
		<svg>
			<script type="module">
				import { value } from './dependency.js';
				log('module', value, this === undefined);
			</script>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			files: { 'dependency.js': `export const value = 'with import';` },
			expected: ['next script', 'module with import true', 'DOMContentLoaded'],
		},
		{
			id: 'svg-script-async',
			title: 'An async SVG script does not block the parser, but delays the load event',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('load', () => log('load'));
		</script>
		<svg>
			<script async href="async.js"></script>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			files: { 'async.js': { body: `log('async');`, delay: 200 } },
			expected: ['next script', 'async', 'load'],
		},
		{
			id: 'svg-script-defer',
			title: 'A defer SVG script runs after parsing and before DOMContentLoaded',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
		</script>
		<svg>
			<script defer href="defer.js"></script>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			files: { 'defer.js': { body: `log('defer');`, delay: 100 } },
			expected: ['next script', 'defer', 'DOMContentLoaded'],
			// Chromium and WebKit don't support defer on SVG scripts, so the script blocks the parser.
			native: {
				chromium: ['defer', 'next script', 'DOMContentLoaded'],
				webkit: ['defer', 'next script', 'DOMContentLoaded'],
			},
		},
		{
			id: 'svg-script-unknown-type',
			title: 'An SVG script with an unknown type is a data block and does not run',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script type="application/json">log('BAD: ran')</script>
		</svg>
		<script>
			log(document.querySelector('svg script').textContent.length, document.querySelector('svg script').type);
		</script>
	</body>
</html>`,
			expected: ['15 application/json'],
		},
		{
			id: 'svg-script-dynamic-inline',
			title: 'An inline SVG script that a script inserts runs right away, whatever its parent is',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			const createSvgScript = (code) => {
				const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
				script.textContent = code;
				return script;
			};
			document.body.append(createSvgScript('log("in body")'));
			document.querySelector('svg').append(createSvgScript('log("in svg")'));
			const wrapper = document.createElement('div');
			wrapper.append(createSvgScript('log("in a wrapper")'));
			document.body.append(wrapper);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['in body', 'in svg', 'in a wrapper', 'end'],
		},
		{
			id: 'svg-script-dynamic-external',
			title: 'An external SVG script that a script inserts is async, fires load, and delays the load event of the page',
			spec: `${SVG}interact.html#ScriptElementHrefAttribute`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			window.addEventListener('load', () => log('window load'));
			const insert = (setHref) => {
				const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
				setHref(script);
				script.addEventListener('load', () => log('script load'));
				document.querySelector('svg').append(script);
			};
			insert((script) => script.setAttribute('href', 'href.js'));
			insert((script) => script.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', 'xlink-href.js'));
			log('end');
		</script>
	</body>
</html>`,
			files: {
				'href.js': { body: `log('href');`, delay: 100 },
				'xlink-href.js': { body: `log('xlink:href');`, delay: 300 },
			},
			expected: ['end', 'href', 'script load', 'xlink:href', 'script load', 'window load'],
		},
		{
			id: 'svg-script-late-text',
			title: 'An empty connected SVG script runs as soon as it gets text',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
			document.querySelector('svg').append(script);
			log('inserted');
			script.textContent = 'log("ran")';
			log('end');
		</script>
	</body>
</html>`,
			expected: ['inserted', 'ran', 'end'],
		},
		{
			id: 'svg-script-late-href',
			title: 'An empty connected SVG script loads as soon as it gets an href or xlink:href',
			spec: `${SVG}interact.html#ScriptElement`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			const insert = () => {
				const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
				document.querySelector('svg').append(script);
				return script;
			};
			insert().setAttribute('href', 'href.js');
			insert().setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', 'xlink-href.js');
			log('end');
		</script>
	</body>
</html>`,
			files: {
				'href.js': { body: `log('href');`, delay: 100 },
				'xlink-href.js': { body: `log('xlink:href');`, delay: 300 },
			},
			expected: ['end', 'href', 'xlink:href'],
		},
		{
			id: 'svg-foreign-object-html-script',
			title: 'An HTML script in a foreignObject in the html runs like any other script',
			spec: `${HTML}parsing.html#html-integration-point`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<foreignObject>
				<script>
					log(document.currentScript instanceof HTMLScriptElement);
				</script>
			</foreignObject>
		</svg>
		<script>
			log('next script');
		</script>
	</body>
</html>`,
			expected: ['true', 'next script'],
		},
		{
			id: 'svg-script-inner-html',
			title: 'SVG scripts parsed by innerHTML never run',
			spec: `${HTML}parsing.html#create-an-element-for-the-token`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			const div = document.querySelector('div');
			div.innerHTML = '<svg><script>log("BAD: ran")<\\/script></svg>';
			document.body.append(div.firstChild);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['end'],
		},
		{
			id: 'svg-script-inner-html-clone',
			title: 'Clones of SVG scripts parsed by innerHTML never run either',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			const div = document.querySelector('div');
			div.innerHTML = '<svg><script>log("clone ran")<\\/script></svg>';
			document.body.append(div.firstChild.cloneNode(true));
			log('end');
		</script>
	</body>
</html>`,
			expected: ['end'],
			// WebKit doesn't copy the "already started" flag when it clones an SVG script.
			native: { webkit: ['clone ran', 'end'] },
		},
		{
			id: 'svg-script-text',
			title: 'The text of an SVG script in the html is markup, with character references and CDATA sections',
			spec: `${HTML}parsing.html#parsing-main-inforeign`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<script>
				if (1 &lt; 2 &amp;&amp; true) log('character references');
			</script>
			<script>
				<![CDATA[ if (1 < 2 && true) log('CDATA section'); ]]>
			</script>
		</svg>
	</body>
</html>`,
			expected: ['character references', 'CDATA section'],
		},
		{
			id: 'svg-script-trusted-types-href',
			title: 'Setting href of an SVG script takes a TrustedScriptURL if the page requires Trusted Types',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			const policy = trustedTypes.createPolicy('test', { createScriptURL: (url) => url });
			const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
			try {
				script.setAttribute('href', 'string.js');
			} catch (error) {
				log(error.name);
			}
			script.setAttribute('href', policy.createScriptURL('trusted.js'));
			document.querySelector('svg').append(script);
		</script>
	</body>
</html>`,
			files: { 'string.js': `log('BAD: string');`, 'trusted.js': `log('trusted');` },
			headers: requireTrustedTypes,
			fragmentRealmHeaders: requireTrustedTypes,
			expected: ['TypeError', 'trusted'],
		},
		{
			id: 'svg-script-trusted-types-text',
			title: 'An SVG script whose text was set to a string does not run if the page requires Trusted Types',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			html: `<!doctype html>
<html>
	<body>
		<svg></svg>
		<script>
			const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
			script.append('log("BAD: ran")');
			document.querySelector('svg').append(script);
			log('end');
		</script>
	</body>
</html>`,
			headers: requireTrustedTypes,
			fragmentRealmHeaders: requireTrustedTypes,
			expected: ['end'],
		},
		{
			id: 'svg-script-use',
			title: 'A script in content that a use element references runs only once',
			spec: `${SVG}struct.html#UseShadowTree`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<defs>
				<g id="shape">
					<rect width="10" height="10" />
					<script>
						log('ran');
					</script>
				</g>
			</defs>
			<use href="#shape" />
			<use href="#shape" />
		</svg>
	</body>
</html>`,
			expected: ['ran'],
		},
		{
			id: 'svg-event-attributes-animation',
			title: 'The onbegin, onrepeat and onend attributes of an SVG animation in the html run in the page',
			spec: `${SVG}interact.html#AnimationEvents`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var fromPage = 'in the page';
		</script>
		<svg>
			<rect width="10" height="10">
				<animate
					attributeName="x"
					to="5"
					dur="0.2s"
					repeatCount="2"
					onbegin="log('begin', window.fromPage)"
					onrepeat="log('repeat', window.fromPage)"
					onend="log('end', window.fromPage)"
				/>
			</rect>
		</svg>
	</body>
</html>`,
			expected: ['begin in the page', 'repeat in the page', 'end in the page'],
		},
		{
			id: 'svg-event-attributes-animation-dynamic',
			title: 'An onbegin attribute that a script sets runs in the page after beginElement()',
			spec: `${SVG}interact.html#AnimationEvents`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<rect width="10" height="10">
				<animate attributeName="x" to="5" dur="0.1s" begin="indefinite" />
			</rect>
		</svg>
		<script>
			var fromPage = 'in the page';
			const animate = document.querySelector('animate');
			animate.setAttribute('onbegin', 'log("begin", window.fromPage)');
			animate.beginElement();
		</script>
	</body>
</html>`,
			expected: ['begin in the page'],
		},
		{
			id: 'svg-event-attributes-load',
			title: 'The onload attribute of an svg element in the html runs in the page, before the load event of the page',
			spec: `${SVG}interact.html#LoadEvent`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var fromPage = 'in the page';
			window.addEventListener('load', () => log('window load'));
		</script>
		<svg onload="log('svg load', window.fromPage)"></svg>
	</body>
</html>`,
			expected: ['svg load in the page', 'window load'],
		},
		{
			id: 'svg-animated-javascript-url',
			title: 'A javascript: URL that an SVG animation sets on a link runs in the page when the link is clicked',
			spec: `${HTML}browsing-the-web.html#the-javascript:-url-special-case`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<a>
				<animate
					attributeName="href"
					to="javascript:void log('clicked', window.fromPage)"
					dur="0.01s"
					fill="freeze"
				/>
				<text y="20">link</text>
			</a>
		</svg>
		<script>
			var fromPage = 'in the page';
			document.querySelector('animate').addEventListener('endEvent', () => {
				document.querySelector('text').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			});
		</script>
	</body>
</html>`,
			expected: ['clicked in the page'],
		},
		{
			id: 'svg-animated-event-attribute',
			title: 'An SVG animation cannot set an event attribute',
			spec: `${SVG}interact.html#EventAttributes`,
			html: `<!doctype html>
<html>
	<body>
		<svg>
			<rect width="10" height="10">
				<set attributeName="onclick" to="log('BAD: ran')" />
			</rect>
		</svg>
		<script>
			window.addEventListener('load', () => {
				setTimeout(() => {
					const rect = document.querySelector('rect');
					rect.addEventListener('click', () => log('listener'));
					rect.dispatchEvent(new MouseEvent('click', { bubbles: true }));
				}, 100);
			});
		</script>
	</body>
</html>`,
			expected: ['listener'],
		},
		{
			id: 'svg-image-script',
			title: 'A script in an SVG that is used as an image never runs',
			spec: `${SVG}conform.html#secure-static-mode`,
			html: `<!doctype html>
<html>
	<body>
		<img src="image.svg" />
		<script>
			window.addEventListener('load', () => {
				log(document.querySelector('img').naturalWidth);
				log(localStorage.getItem('image-script'));
			});
		</script>
	</body>
</html>`,
			files: {
				'image.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10">
	<script>localStorage.setItem('image-script', 'BAD: ran')</script>
</svg>`,
			},
			expected: ['20', 'null'],
		},
		{
			id: 'mathml-script',
			title: 'A script directly in math is a MathML element that never runs, but one in mtext is an HTML script',
			spec: `${HTML}parsing.html#mathml-text-integration-point`,
			html: `<!doctype html>
<html>
	<body>
		<math>
			<script id="mathml">log('BAD: ran')</script>
			<mtext><script>log('in mtext')</script></mtext>
		</math>
		<script>
			const script = document.getElementById('mathml');
			log(script.namespaceURI, script.getAttribute('type'));
		</script>
	</body>
</html>`,
			expected: ['in mtext', 'http://www.w3.org/1998/Math/MathML null'],
		},
		{
			id: 'xml-document-created-script',
			title: 'A script created in an XML document runs when it is inserted into the page',
			spec: `${DOM}#dom-domimplementation-createdocument`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const XHTML = 'http://www.w3.org/1999/xhtml';
			const xml = document.implementation.createDocument(XHTML, 'html');
			const script = xml.createElementNS(XHTML, 'script');
			script.textContent = 'log("ran")';
			document.body.append(script);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['ran', 'end'],
		},
		{
			id: 'xml-document-connected-script',
			title: 'A script that was connected in an XML document without a window does not run there',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const XHTML = 'http://www.w3.org/1999/xhtml';
			const xml = document.implementation.createDocument(XHTML, 'html');
			const script = xml.createElementNS(XHTML, 'script');
			script.textContent = 'log("ran")';
			xml.documentElement.append(script);
			log('connected in the XML document');
			document.body.append(script);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['connected in the XML document', 'end'],
		},
		{
			id: 'xml-domparser-scripts',
			title: 'Scripts from DOMParser never run, whichever XML type was parsed and however they get into the page',
			spec: `${HTML}dynamic-markup-insertion.html#dom-domparser-parsefromstring`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const parse = (type, namespace) =>
				new DOMParser().parseFromString(
					'<root xmlns="' + namespace + '"><script>log("BAD: ' + type + '")<\\/script></root>',
					type,
				).documentElement;
			for (const [type, namespace] of [
				['image/svg+xml', 'http://www.w3.org/2000/svg'],
				['text/xml', 'http://www.w3.org/1999/xhtml'],
				['application/xhtml+xml', 'http://www.w3.org/1999/xhtml'],
			]) {
				const root = parse(type, namespace);
				document.body.append(document.importNode(root, true));
				document.body.append(root);
				log(type, root.isConnected);
			}
		</script>
	</body>
</html>`,
			expected: ['image/svg+xml true', 'text/xml true', 'application/xhtml+xml true'],
		},
		{
			id: 'xml-document-write-throws',
			title: 'document.open(), write(), writeln() and close() throw on an XML document',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const xml = document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'html');
			for (const method of ['open', 'write', 'writeln', 'close']) {
				try {
					xml[method]();
					log(method, 'did not throw');
				} catch (error) {
					log(method, error.name, error instanceof DOMException);
				}
			}
		</script>
	</body>
</html>`,
			expected: [
				'open InvalidStateError true',
				'write InvalidStateError true',
				'writeln InvalidStateError true',
				'close InvalidStateError true',
			],
		},
		{
			id: 'xhtml-page-scripts',
			title: 'Scripts of an XHTML page can be self-closing or in CDATA sections, and run in document order',
			spec: `${HTML}xhtml.html#parsing-xhtml-documents`,
			html: `<html xmlns="http://www.w3.org/1999/xhtml">
	<head>
		<title>XHTML</title>
	</head>
	<body>
		<script src="external.js" />
		<script><![CDATA[
			if (1 < 2 && true) log('inline');
		]]></script>
	</body>
</html>`,
			headers: { 'content-type': 'application/xhtml+xml' },
			files: { 'external.js': { body: `log('external');`, delay: 100 } },
			expected: ['external', 'inline'],
		},
		{
			id: 'xhtml-page-write-throws',
			title: 'document.write() throws in an XHTML page',
			spec: `${HTML}dynamic-markup-insertion.html#document-write-steps`,
			html: `<html xmlns="http://www.w3.org/1999/xhtml">
	<head>
		<title>XHTML</title>
	</head>
	<body>
		<script>
			try {
				document.write('text');
				log('did not throw');
			} catch (error) {
				log(error.name);
			}
		</script>
	</body>
</html>`,
			headers: { 'content-type': 'application/xhtml+xml' },
			expected: ['InvalidStateError'],
		},
		{
			id: 'xslt-stylesheet-scripts',
			title: 'Scripts in the result of the XSLT stylesheet of an XML page run in document order',
			spec: `${HTML}scripting.html#scriptTagXSLT`,
			html: `<?xml version="1.0"?>
<?xml-stylesheet type="text/xsl" href="page.xsl"?>
<page />`,
			headers: { 'content-type': 'text/xml' },
			files: {
				'page.xsl': {
					headers: { 'content-type': 'text/xsl' },
					body: `<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
	<xsl:output method="html" />
	<xsl:template match="/">
		<html>
			<body>
				<script src="external.js"></script>
				<script>log('inline');</script>
			</body>
		</html>
	</xsl:template>
</xsl:stylesheet>`,
				},
				'external.js': { body: `log('external');`, delay: 100 },
			},
			expected: ['external', 'inline'],
			native: { chromium: 'unsupported' },
		},
	],
};
