import type { CaseGroup } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';
const DOM = 'https://dom.spec.whatwg.org/';

export const dynamicScripts: CaseGroup = {
	group: 'Scripts created by script',
	cases: [
		// createElement('script') and insertion

		{
			id: 'dynamic-inline-classic',
			title: 'An inline script runs synchronously when it is inserted',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.textContent = "log('inserted', typeof pageGlobal)";
			log('before');
			document.body.append(script);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['before', 'inserted number', 'after'],
		},
		{
			id: 'dynamic-inline-insertion-methods',
			title: 'appendChild, insertBefore and replaceChild run an inline script before they return',
			spec: `${HTML}scripting.html#script-processing-inline`,
			html: `<!doctype html>
<html>
	<body>
		<div id="target"><i></i></div>
		<script>
			const target = document.getElementById('target');
			function createScript(name) {
				const script = document.createElement('script');
				script.textContent = "log('" + name + "', document.currentScript.parentNode.id)";
				return script;
			}
			const old = target.firstChild;
			log('returned', target.replaceChild(createScript('replaceChild'), old) === old);
			target.insertBefore(createScript('insertBefore'), target.firstChild);
			log('returned');
			target.appendChild(createScript('appendChild'));
			log('returned');
		</script>
	</body>
</html>`,
			expected: [
				'replaceChild target',
				'returned true',
				'insertBefore target',
				'returned',
				'appendChild target',
				'returned',
			],
		},
		{
			id: 'dynamic-inline-nested',
			title: 'A script that a running script inserts runs nested in it',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function createScript(id, code) {
				const script = document.createElement('script');
				script.id = id;
				script.textContent = code;
				return script;
			}
			document.body.append(
				createScript(
					'outer',
					"log(document.currentScript.id);" +
						"document.body.append(createScript('inner', 'log(document.currentScript.id)'));" +
						"log(document.currentScript.id);" +
						"document.currentScript.remove();"
				),
				createScript('next', 'log(document.currentScript.id)')
			);
			log('outer removed', document.getElementById('outer') === null);
		</script>
	</body>
</html>`,
			expected: ['outer', 'inner', 'outer', 'next', 'outer removed true'],
		},
		{
			id: 'dynamic-inline-no-microtask-checkpoint',
			title: 'Microtasks wait until the outermost script has finished, not only the script that it inserted',
			spec: `${HTML}webappapis.html#clean-up-after-running-script`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			Promise.resolve().then(() => log('microtask 1'));
			const script = document.createElement('script');
			script.textContent = "log('inserted'); Promise.resolve().then(() => log('microtask 2'));";
			document.body.append(script);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['inserted', 'end', 'microtask 1', 'microtask 2'],
		},
		{
			id: 'dynamic-external',
			title: 'External scripts run when they are fetched, in any order, and then fire load',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			for (const name of ['slow', 'fast']) {
				const script = document.createElement('script');
				script.src = name + '.js';
				script.onload = () => log('load', name);
				document.body.append(script);
			}
			log('inserted');
		</script>
	</body>
</html>`,
			files: {
				'slow.js': { body: `log('slow', typeof pageGlobal);`, delay: 200 },
				'fast.js': `log('fast', typeof pageGlobal);`,
			},
			expected: ['inserted', 'fast number', 'load fast', 'slow number', 'load slow'],
		},
		{
			id: 'dynamic-external-defer-ignored',
			title: 'The defer attribute has no effect on a script created by script',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			const script = document.createElement('script');
			script.src = 'a.js';
			script.defer = true;
			document.head.append(script);
		</script>
	</head>
	<body></body>
</html>`,
			files: { 'a.js': { body: `log('a');`, delay: 200 } },
			expected: ['DOMContentLoaded', 'a'],
		},
		{
			id: 'dynamic-external-blob-and-data-url',
			title: 'Scripts with a blob: or data: URL run in the page like other external scripts',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const blob = new Blob(["log('blob', typeof pageGlobal)"], { type: 'text/javascript' });
			const blobScript = document.createElement('script');
			blobScript.src = URL.createObjectURL(blob);
			blobScript.onload = () => {
				log('load blob');
				const dataScript = document.createElement('script');
				dataScript.src = "data:text/javascript,log('data', typeof pageGlobal)";
				dataScript.onload = () => log('load data');
				document.body.append(dataScript);
			};
			document.body.append(blobScript);
		</script>
	</body>
</html>`,
			expected: ['blob number', 'load blob', 'data number', 'load data'],
		},
		{
			id: 'classic-same-url-twice',
			title: 'A classic script runs once for each script element that refers to it',
			spec: `${HTML}webappapis.html#fetch-a-classic-script`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var runs = 0;
		</script>
		<script src="a.js"></script>
		<script src="a.js"></script>
		<script>
			for (let i = 0; i < 2; i++) {
				const script = document.createElement('script');
				script.src = 'a.js';
				document.body.append(script);
			}
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('run', ++runs);` },
			expected: ['run 1', 'run 2', 'run 3', 'run 4'],
		},

		// async

		{
			id: 'dynamic-async-false-order',
			title: 'External scripts with async = false run in the order in which they were inserted',
			spec: `${HTML}scripting.html#script-processing-src-sync`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			for (const src of ['slow.js', 'fast.js']) {
				const script = document.createElement('script');
				script.src = src;
				script.async = false;
				document.body.append(script);
			}
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('slow');`, delay: 200 }, 'fast.js': `log('fast');` },
			expected: ['slow', 'fast'],
		},
		{
			id: 'dynamic-async-false-order-in-fragment',
			title: 'External scripts with async = false that are inserted at once run in tree order',
			spec: `${HTML}scripting.html#script-processing-src-sync`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const fragment = document.createDocumentFragment();
			for (const src of ['slow.js', 'fast.js']) {
				const script = document.createElement('script');
				script.src = src;
				script.async = false;
				fragment.append(script);
			}
			document.body.append(fragment);
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('slow');`, delay: 200 }, 'fast.js': `log('fast');` },
			expected: ['slow', 'fast'],
		},
		{
			id: 'dynamic-async-false-external-module',
			title: 'Classic scripts and external modules with async = false share one order',
			spec: `${HTML}scripting.html#script-processing-src-sync`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insert(src, type) {
				const script = document.createElement('script');
				script.type = type;
				script.src = src;
				script.async = false;
				document.body.append(script);
			}
			insert('slow.js', 'text/javascript');
			insert('module.js', 'module');
			insert('fast.js', 'text/javascript');
		</script>
	</body>
</html>`,
			files: {
				'slow.js': { body: `log('slow classic script');`, delay: 500 },
				'module.js': { body: `log('module');`, delay: 250 },
				'fast.js': `log('fast classic script');`,
			},
			expected: ['slow classic script', 'module', 'fast classic script'],
		},
		{
			id: 'dynamic-async-false-inline-module',
			title: 'An inline module with async = false waits for the scripts that were inserted before it',
			spec: `${HTML}scripting.html#script-processing-src-sync`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const classic = document.createElement('script');
			classic.src = 'slow.js';
			classic.async = false;
			document.body.append(classic);

			const module = document.createElement('script');
			module.type = 'module';
			module.textContent = "log('inline module')";
			module.async = false;
			document.body.append(module);
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('slow classic script');`, delay: 200 } },
			expected: ['slow classic script', 'inline module'],
			// Firefox runs inline modules as if they were async
			native: { firefox: ['inline module', 'slow classic script'] },
		},
		{
			id: 'dynamic-async-attribute-toggle',
			title: 'Adding and removing the async attribute makes scripts run in order, like async = false',
			spec: `${HTML}scripting.html#script-force-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			for (const src of ['slow.js', 'fast.js']) {
				const script = document.createElement('script');
				script.src = src;
				script.setAttribute('async', '');
				script.removeAttribute('async');
				document.body.append(script);
			}
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `log('slow');`, delay: 200 }, 'fast.js': `log('fast');` },
			expected: ['slow', 'fast'],
		},
		{
			id: 'script-async-property-parser-inserted',
			title: 'script.async is false for a script in the HTML without the attribute',
			spec: `${HTML}scripting.html#dom-script-async`,
			html: `<!doctype html>
<html>
	<body>
		<script id="plain">
			log('plain', document.getElementById('plain').async);
		</script>
		<script id="async" async>
			log('async', document.getElementById('async').async);
		</script>
	</body>
</html>`,
			expected: ['plain false', 'async true'],
		},
		{
			id: 'script-async-property-empty-parser-inserted',
			title: 'The async property of a parser-inserted script is true if the script is empty',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script id="empty"></script>
		<script id="inline">
			log(document.getElementById('empty').async, document.getElementById('inline').async);
		</script>
	</body>
</html>`,
			expected: ['true false'],
		},
		{
			id: 'script-async-property-created',
			title: 'script.async is true for a created script, until the property or the attribute is changed',
			spec: `${HTML}scripting.html#dom-script-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			log('created', script.async, script.hasAttribute('async'));

			script.async = false;
			log('async = false', script.async);
			log('clone', script.cloneNode().async);

			const toggled = document.createElement('script');
			toggled.setAttribute('async', '');
			toggled.removeAttribute('async');
			log('attribute toggled', toggled.async);
		</script>
	</body>
</html>`,
			expected: ['created true false', 'async = false false', 'clone true', 'attribute toggled false'],
		},

		// modules

		{
			id: 'dynamic-module-inline',
			title: 'An inserted inline module never runs synchronously',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.type = 'module';
			script.textContent = "import { name } from './dep.js'; log(name, typeof pageGlobal);";
			document.body.append(script);
			log('inserted');
		</script>
	</body>
</html>`,
			files: { 'dep.js': `export const name = 'module';` },
			expected: ['inserted', 'module number'],
		},
		{
			id: 'dynamic-module-external',
			title: 'An inserted external module runs once its imports are fetched, and then fires load',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.type = 'module';
			script.src = 'main.js';
			script.onload = () => log('load');
			document.body.append(script);
			log('inserted');
		</script>
	</body>
</html>`,
			files: {
				'main.js': `import './dep.js';\nlog('main', typeof pageGlobal);`,
				'dep.js': { body: `log('dep', typeof pageGlobal);`, delay: 100 },
			},
			expected: ['inserted', 'dep number', 'main number', 'load'],
		},
		{
			id: 'dynamic-module-import-error',
			title: 'A module with an import that cannot be fetched fires error and does not run',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const inline = document.createElement('script');
			inline.type = 'module';
			inline.textContent = "import './missing.js'; log('never');";
			inline.onload = () => log('load inline');
			inline.onerror = () => {
				log('error inline');
				const external = document.createElement('script');
				external.type = 'module';
				external.src = 'main.js';
				external.onload = () => log('load external');
				external.onerror = () => log('error external');
				document.body.append(external);
			};
			document.body.append(inline);
		</script>
	</body>
</html>`,
			files: { 'main.js': `import './missing-too.js';\nlog('never');` },
			expected: ['error inline', 'error external'],
		},
		{
			id: 'dynamic-module-inline-no-load-event',
			title: 'An inline module does not fire load, because it is not from an external file',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.type = 'module';
			script.textContent = "log('module'); setTimeout(() => log('end'), 100);";
			script.onload = () => log('load');
			document.body.append(script);
		</script>
	</body>
</html>`,
			expected: ['module', 'end'],
		},

		// scripts made by, or inserted through, other APIs

		{
			id: 'import-node-script',
			title: 'A script copied with document.importNode() runs when it is inserted',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.textContent = "log('imported', typeof pageGlobal)";
			document.body.append(document.importNode(script, true));
			log('after');
		</script>
	</body>
</html>`,
			expected: ['imported number', 'after'],
		},
		{
			id: 'import-node-document-fragment',
			title: 'Scripts in a document fragment copied with document.importNode() run when the copy is inserted',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			function createScript(name) {
				const script = document.createElement('script');
				script.textContent = "log('" + name + "', typeof pageGlobal)";
				return script;
			}
			const template = document.createElement('template');
			template.content.append(createScript('in template content'));
			const copy = document.importNode(template.content, true);
			copy.append(createScript('added to the copy'));
			log('copied');
			document.body.append(copy);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['copied', 'in template content number', 'added to the copy number', 'after'],
		},
		{
			id: 'import-node-parsed-template-content',
			title: 'Scripts of a template in the HTML run when a copy made with document.importNode() is inserted',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<template id="template">
			<p><script>log('in template', typeof pageGlobal)</script></p>
		</template>
		<script>
			var pageGlobal = 1;
			document.body.append(document.importNode(document.getElementById('template').content, true));
			log('after');
		</script>
	</body>
</html>`,
			expected: ['in template number', 'after'],
		},
		{
			id: 'script-created-by-other-document',
			title: 'A script created by another document runs in the page into which it is inserted',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const otherDocument = document.implementation.createHTMLDocument();
			const script = otherDocument.createElement('script');
			script.textContent = "log('inserted', typeof pageGlobal)";
			document.body.append(script);
			log('after', script.ownerDocument === document);
		</script>
	</body>
</html>`,
			expected: ['inserted number', 'after true'],
		},
		{
			id: 'script-in-undefined-custom-element',
			title: 'A script inside an element with a custom element name runs when that element is inserted',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const container = document.createElement('x-undefined-container');
			const script = document.createElement('script');
			script.textContent = "log('inserted', typeof pageGlobal)";
			container.append(script);
			log('before');
			document.body.append(container);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['before', 'inserted number', 'after'],
		},
		{
			id: 'script-in-defined-custom-element',
			title: 'A script inside a custom element runs when the custom element is inserted',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			customElements.define('x-script-container', class extends HTMLElement {});
			const container = document.createElement('x-script-container');
			const script = document.createElement('script');
			script.textContent = "log('inserted', typeof pageGlobal)";
			container.append(script);
			log('before');
			document.body.append(container);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['before', 'inserted number', 'after'],
		},
		{
			id: 'range-insert-node-script',
			title: 'Range.insertNode() runs the script that it inserts, or all scripts of a document fragment in tree order',
			spec: `${DOM}#dom-range-insertnode`,
			html: `<!doctype html>
<html>
	<body>
		<div id="target"></div>
		<script>
			var pageGlobal = 1;
			function createScript(name) {
				const script = document.createElement('script');
				script.textContent = "log('" + name + "', typeof pageGlobal)";
				return script;
			}
			const range = document.createRange();
			range.selectNodeContents(document.getElementById('target'));
			range.insertNode(createScript('script'));
			log('after');

			const fragment = document.createDocumentFragment();
			fragment.append(createScript('first'), createScript('second'));
			range.insertNode(fragment);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['script number', 'after', 'first number', 'second number', 'after'],
		},
		{
			id: 'shadow-root-insert-script',
			title: 'Scripts inserted into a shadow root run in the page',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<div id="host"></div>
		<script>
			var pageGlobal = 1;
			function createScript(name) {
				const script = document.createElement('script');
				script.textContent = "log('" + name + "', typeof pageGlobal)";
				return script;
			}
			const shadowRoot = document.getElementById('host').attachShadow({ mode: 'open' });
			shadowRoot.append(createScript('in the shadow root'));
			log('after');

			const div = document.createElement('div');
			shadowRoot.append(div);
			div.append(createScript('in an element of the shadow root'));
			log('after');
		</script>
	</body>
</html>`,
			expected: ['in the shadow root number', 'after', 'in an element of the shadow root number', 'after'],
		},
		{
			id: 'shadow-root-insert-external-script',
			title: 'External scripts and modules inserted into a shadow root run in the page and fire load',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<div id="host"></div>
		<script>
			var pageGlobal = 1;
			const shadowRoot = document.getElementById('host').attachShadow({ mode: 'open' });
			function insert(src, type) {
				const script = document.createElement('script');
				script.type = type;
				script.src = src;
				script.async = false;
				script.onload = () => log('load', src);
				shadowRoot.append(script);
			}
			insert('classic.js', 'text/javascript');
			insert('module.js', 'module');
		</script>
	</body>
</html>`,
			files: {
				'classic.js': `log('classic', typeof pageGlobal);`,
				'module.js': { body: `log('module', typeof pageGlobal);`, delay: 100 },
			},
			expected: ['classic number', 'load classic.js', 'module number', 'load module.js'],
		},
		{
			id: 'shadow-root-current-script',
			title: 'document.currentScript is null while a script in a shadow tree runs',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<div id="host"></div>
		<script>
			const script = document.createElement('script');
			script.textContent = "log('in the shadow tree', document.currentScript)";
			document.getElementById('host').attachShadow({ mode: 'open' }).append(script);
			log('in the document', document.currentScript.localName);
		</script>
	</body>
</html>`,
			expected: ['in the shadow tree null', 'in the document script'],
		},

		// scripts that are empty when they are connected

		{
			id: 'empty-script-filled-by-insertion',
			title: 'An empty script in the page runs synchronously when text is inserted into it',
			spec: `${HTML}scripting.html#script-processing-empty`,
			html: `<!doctype html>
<html>
	<body>
		<script id="empty"></script>
		<script>
			var pageGlobal = 1;
			document.getElementById('empty').append("log('in the HTML', typeof pageGlobal)");
			log('after');

			const created = document.createElement('script');
			document.body.append(created);
			created.append("log('created', typeof pageGlobal)");
			log('after');
		</script>
	</body>
</html>`,
			expected: ['in the HTML number', 'after', 'created number', 'after'],
		},
		{
			id: 'empty-script-filled-by-parent-methods',
			title: 'Every method that inserts a child into an empty script runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insertEmptyScript() {
				const script = document.createElement('script');
				document.body.append(script);
				return script;
			}
			const text = (name) => document.createTextNode("log('" + name + "', document.currentScript.localName)");

			insertEmptyScript().appendChild(text('appendChild'));
			insertEmptyScript().insertBefore(text('insertBefore'), null);
			insertEmptyScript().append(text('append'));
			insertEmptyScript().prepend(text('prepend'));
			insertEmptyScript().replaceChildren(text('replaceChildren'));
			log('end');
		</script>
	</body>
</html>`,
			expected: [
				'appendChild script',
				'insertBefore script',
				'append script',
				'prepend script',
				'replaceChildren script',
				'end',
			],
		},
		{
			id: 'empty-script-filled-by-sibling-methods',
			title: 'Replacing the comment in an otherwise empty script with text, or adding text next to it, runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insertComment() {
				const script = document.createElement('script');
				const comment = document.createComment('not a script text');
				script.append(comment);
				document.body.append(script);
				return comment;
			}
			const text = (name) => document.createTextNode("log('" + name + "', document.currentScript.localName)");

			const comment = insertComment();
			comment.parentNode.replaceChild(text('replaceChild'), comment);
			insertComment().replaceWith(text('replaceWith'));
			insertComment().before(text('before'));
			insertComment().after(text('after'));
			log('end');
		</script>
	</body>
</html>`,
			expected: ['replaceChild script', 'replaceWith script', 'before script', 'after script', 'end'],
		},
		{
			id: 'empty-script-comment-element-whitespace',
			title: 'Comments, elements and empty text do not start an empty script, but whitespace does',
			spec: `${HTML}scripting.html#script-processing-empty`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			document.body.append(script);
			script.append(document.createComment('comment'));
			script.append(document.createElement('b'));
			script.append('');
			log('still not started');
			script.append("log('text')");
			script.append("log('never, because the script already ran')");

			const whitespace = document.createElement('script');
			document.body.append(whitespace);
			whitespace.append(' ');
			whitespace.append("log('never, because the whitespace ran')");
			log('end');
		</script>
	</body>
</html>`,
			expected: ['still not started', 'text', 'end'],
		},
		{
			id: 'empty-script-filled-by-text-setters',
			title: 'Setting text, textContent or innerText of an empty script in the page runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			for (const property of ['text', 'textContent', 'innerText']) {
				const script = document.createElement('script');
				document.body.append(script);
				script[property] = "log('" + property + "', typeof pageGlobal)";
				log('after');
			}
		</script>
	</body>
</html>`,
			expected: ['text number', 'after', 'textContent number', 'after', 'innerText number', 'after'],
		},
		{
			id: 'empty-script-filled-by-inner-html',
			title: 'Setting innerHTML of an empty script in the page runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			document.body.append(script);
			script.innerHTML = "log('innerHTML', typeof pageGlobal)";
			log('after');
		</script>
	</body>
</html>`,
			expected: ['innerHTML number', 'after'],
		},
		{
			id: 'empty-script-filled-by-insert-adjacent-html',
			title: 'insertAdjacentHTML() into an empty script in the page runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			document.body.append(script);
			script.insertAdjacentHTML('beforeend', "log('insertAdjacentHTML', typeof pageGlobal)");
			log('after');
		</script>
	</body>
</html>`,
			expected: ['insertAdjacentHTML number', 'after'],
			// Firefox inserts the text, but doesn't run the script
			native: { firefox: ['after'] },
		},
		{
			id: 'empty-script-filled-by-insert-adjacent-text',
			title: 'insertAdjacentText() into an empty script in the page runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			document.body.append(script);
			script.insertAdjacentText('beforeend', "log('insertAdjacentText', typeof pageGlobal)");
			log('after');
		</script>
	</body>
</html>`,
			expected: ['insertAdjacentText number', 'after'],
		},
		{
			id: 'empty-script-filled-by-character-data',
			title: 'Changing the data of an empty text node in a script in the page runs the script',
			spec: `${DOM}#concept-cd-replace`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insertEmptyText() {
				const script = document.createElement('script');
				const text = document.createTextNode('');
				script.append(text);
				document.body.append(script);
				return text;
			}
			insertEmptyText().data = "log('data')";
			insertEmptyText().nodeValue = "log('nodeValue')";
			insertEmptyText().textContent = "log('textContent')";
			insertEmptyText().appendData("log('appendData')");
			insertEmptyText().insertData(0, "log('insertData')");
			insertEmptyText().replaceData(0, 0, "log('replaceData')");
			log('end');
		</script>
	</body>
</html>`,
			expected: ['data', 'nodeValue', 'textContent', 'appendData', 'insertData', 'replaceData', 'end'],
			// Chromium doesn't react to changes of the data
			native: { chromium: ['end'] },
		},
		{
			id: 'empty-script-then-src',
			title: 'Setting src of an empty script in the page fetches and runs it, and fires load',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.onload = () => log('load');
			document.body.append(script);
			script.src = 'a.js';
			log('src set');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a', typeof pageGlobal);` },
			expected: ['src set', 'a number', 'load'],
		},
		{
			id: 'empty-script-then-src-attribute-methods',
			title: 'Every way to add a src attribute to an empty script in the page runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insertEmptyScript(id) {
				const script = document.createElement('script');
				script.id = id;
				document.body.append(script);
				return script;
			}
			function createSrc() {
				const src = document.createAttribute('src');
				src.value = 'a.js';
				return src;
			}
			insertEmptyScript('setAttribute').setAttribute('src', 'a.js');
			insertEmptyScript('setAttributeNS').setAttributeNS(null, 'src', 'a.js');
			insertEmptyScript('setAttributeNode').setAttributeNode(createSrc());
			insertEmptyScript('setNamedItem').attributes.setNamedItem(createSrc());
		</script>
	</body>
</html>`,
			files: { 'a.js': `log(document.currentScript.id);` },
			expected: [['setAttribute', 'setAttributeNS', 'setAttributeNode', 'setNamedItem']],
		},
		{
			id: 'empty-script-then-empty-src',
			title: 'An empty src on an empty script in the page fires error, and uses the script up',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insertEmptyScript(name) {
				const script = document.createElement('script');
				script.onerror = () => log('error', name);
				document.body.append(script);
				return script;
			}
			const script = insertEmptyScript('src');
			script.src = '';
			insertEmptyScript('setAttribute').setAttribute('src', '');
			insertEmptyScript('toggleAttribute').toggleAttribute('src');
			log('src set');

			script.src = 'a.js';
			setTimeout(() => log('end'), 300);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('never');` },
			expected: ['src set', 'error src', 'error setAttribute', 'error toggleAttribute', 'end'],
			// Chromium ignores an empty src here, so the later one still counts
			native: { chromium: ['src set', 'never', 'end'] },
		},
		{
			id: 'clone-of-empty-script',
			title: 'A clone of an empty script in the page runs, because the original was never started',
			spec: `${HTML}scripting.html#already-started`,
			html: `<!doctype html>
<html>
	<body>
		<script id="empty"></script>
		<script>
			const clone = document.getElementById('empty').cloneNode();
			clone.textContent = "log('clone of a script in the HTML')";
			document.body.append(clone);

			const created = document.createElement('script');
			document.body.append(created);
			const createdClone = created.cloneNode();
			createdClone.textContent = "log('clone of a created script')";
			document.body.append(createdClone);

			const externalClone = created.cloneNode();
			externalClone.src = 'a.js';
			document.body.append(externalClone);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('clone with src');` },
			expected: ['clone of a script in the HTML', 'clone of a created script', 'clone with src'],
		},
		{
			id: 'script-in-empty-script',
			title: 'A script inserted into an empty script together with text runs after that text',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const outer = document.createElement('script');
			document.body.append(outer);
			const inner = document.createElement('script');
			inner.textContent = "log('inner', typeof pageGlobal)";
			outer.append("log('outer 1', typeof pageGlobal);", inner, "log('outer 2', typeof pageGlobal);");
			log('after');
		</script>
	</body>
</html>`,
			expected: ['outer 1 number', 'outer 2 number', 'inner number', 'after'],
			// Firefox doesn't insert nodes atomically
			native: { firefox: ['inner number', 'outer 1 number', 'outer 2 number', 'after'] },
		},
		{
			id: 'script-in-data-block',
			title: 'A script inserted into a data block runs, although the data block does not',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data"></script>
		<script>
			var pageGlobal = 1;
			const inner = document.createElement('script');
			inner.textContent = "log('inner', typeof pageGlobal)";
			document.getElementById('data').append("log('never');", inner);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['inner number', 'after'],
		},

		// data blocks that become scripts

		{
			id: 'data-block-type-changed',
			title: 'Changing the type of a data block to JavaScript does not run it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="inline">
			log('never');
		</script>
		<script type="text/plain" id="external" src="a.js"></script>
		<script>
			document.getElementById('inline').type = 'text/javascript';
			document.getElementById('external').removeAttribute('type');
			setTimeout(() => log('end'), 300);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('never');` },
			expected: ['end'],
		},
		{
			// The specification's children changed steps don't exclude removals, but all browsers do, and so does
			// https://github.com/web-platform-tests/wpt/blob/master/dom/nodes/insertion-removing-steps/script-does-not-run-on-child-removal.window.js
			id: 'data-block-type-changed-child-removed',
			title: 'Removing a child of a script that has not started does not run it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.type = 'text/plain';
			script.append("log('never');", "log('removed');");
			document.body.append(script);
			script.type = 'text/javascript';
			script.lastChild.remove();
			log('end');
		</script>
	</body>
</html>`,
			expected: ['end'],
		},
		{
			id: 'data-block-activated-by-new-src',
			title: 'Adding a src attribute to a data block whose type became JavaScript runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data" data-src="a.js"></script>
		<script>
			var pageGlobal = 1;
			const script = document.getElementById('data');
			script.onload = () => log('load');
			script.type = 'text/javascript';
			script.src = script.dataset.src;
			log('src set');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a', typeof pageGlobal);` },
			expected: ['src set', 'a number', 'load'],
		},
		{
			id: 'data-block-activated-by-src',
			title: 'Setting src of a data block whose type became JavaScript runs it, even if src stays the same',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data" src="a.js"></script>
		<script>
			var pageGlobal = 1;
			const script = document.getElementById('data');
			script.onload = () => log('load');
			script.type = 'text/javascript';
			script.src = script.src;
			log('src set');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a', typeof pageGlobal);` },
			expected: ['src set', 'a number', 'load'],
			// Firefox only reacts to a src attribute that is added, not to one that changes
			native: { firefox: ['src set'] },
		},
		{
			id: 'data-block-activated-by-src-attr-value',
			title: 'Changing the value of the src Attr node of a data block whose type became JavaScript runs it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data" src="old.js"></script>
		<script>
			var pageGlobal = 1;
			const script = document.getElementById('data');
			script.type = 'text/javascript';
			script.getAttributeNode('src').value = 'new.js';
			log('src set');
		</script>
	</body>
</html>`,
			files: { 'old.js': `log('old');`, 'new.js': `log('new', typeof pageGlobal);` },
			expected: ['src set', 'new number'],
			// Firefox only reacts to a src attribute that is added, not to one that changes
			native: { firefox: ['src set'] },
		},
		{
			id: 'data-block-activated-by-child',
			title: 'Inserting a child into a data block whose type became JavaScript runs it synchronously',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data">
			log('data block', typeof pageGlobal);
		</script>
		<script>
			var pageGlobal = 1;
			const script = document.getElementById('data');
			script.type = 'text/javascript';
			script.append("log('appended');");
			log('after');
		</script>
	</body>
</html>`,
			expected: ['data block number', 'appended', 'after'],
		},
		{
			id: 'data-block-activated-by-text-content',
			title: 'Replacing the text of a data block whose type became JavaScript runs the new text synchronously',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="data">
			log('never');
		</script>
		<script>
			var pageGlobal = 1;
			const script = document.getElementById('data');
			script.type = 'text/javascript';
			script.textContent = "log('new text', typeof pageGlobal)";
			log('after');
		</script>
	</body>
</html>`,
			expected: ['new text number', 'after'],
		},
		{
			id: 'data-block-activated-by-reinsertion',
			title: 'A data block whose type became JavaScript runs when it, or its parent, is inserted again',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" id="first">
			log('moved', typeof pageGlobal);
		</script>
		<div id="parent">
			<script type="text/plain" id="second">
				log('parent moved', typeof pageGlobal);
			</script>
		</div>
		<script>
			var pageGlobal = 1;
			const first = document.getElementById('first');
			first.type = 'text/javascript';
			first.parentNode.insertBefore(first, first.nextSibling);
			log('after');

			document.getElementById('second').type = 'text/javascript';
			document.body.append(document.getElementById('parent'));
			log('after');
		</script>
	</body>
</html>`,
			expected: ['moved number', 'after', 'parent moved number', 'after'],
		},
		{
			id: 'data-block-replaced-by-script',
			title: 'A script that replaces a data block, as consent managers do it, runs',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script type="text/plain" data-consent>
			log('inline', typeof pageGlobal);
		</script>
		<script type="text/plain" data-consent src="a.js"></script>
		<script>
			var pageGlobal = 1;
			const [inline, external] = document.querySelectorAll('[data-consent]');

			const clone = inline.cloneNode(true);
			clone.type = 'text/javascript';
			inline.replaceWith(clone);
			log('after');

			const script = document.createElement('script');
			for (const { name, value } of external.attributes) {
				if (name !== 'type') script.setAttribute(name, value);
			}
			external.parentNode.replaceChild(script, external);
			log('after');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('external', typeof pageGlobal);` },
			expected: ['inline number', 'after', 'after', 'external number'],
		},
		{
			id: 'parser-script-with-late-type-is-async',
			title: 'A defer script that only becomes runnable later is async, so DOMContentLoaded does not wait for it',
			spec: `${HTML}scripting.html#script-force-async`,
			html: `<!doctype html>
<html>
	<head>
		<script type="text/plain" id="late" defer src="a.js"></script>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			const script = document.getElementById('late');
			script.type = 'text/javascript';
			script.parentNode.insertBefore(script, null);
			log('async', script.async);
		</script>
	</head>
	<body></body>
</html>`,
			files: { 'a.js': { body: `log('a');`, delay: 200 } },
			expected: ['async true', 'DOMContentLoaded', 'a'],
		},
		{
			id: 'parser-script-with-late-src-is-async',
			title: 'An empty defer script that gets its src later is async, so DOMContentLoaded does not wait for it',
			spec: `${HTML}scripting.html#script-force-async`,
			html: `<!doctype html>
<html>
	<head>
		<script id="late" defer></script>
		<script>
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			document.getElementById('late').src = 'a.js';
			log('src set');
		</script>
	</head>
	<body></body>
</html>`,
			files: { 'a.js': { body: `log('a');`, delay: 200 } },
			expected: ['src set', 'DOMContentLoaded', 'a'],
		},

		// src and text

		{
			id: 'src-and-text-parser-inserted',
			title: 'The text of a script with a src attribute never runs, even if the file is missing or src is empty',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
<html>
	<body>
		<script src="a.js">
			log('never');
		</script>
		<script src="missing.js">
			log('never, although the file is missing');
		</script>
		<script src="">
			log('never, although src is empty');
		</script>
		<script>
			log('end');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['a', 'end'],
		},
		{
			id: 'src-and-text-dynamic',
			title:
				'The text of a created script with a src attribute never runs, even if the file is missing or src is empty',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function insert(name, src) {
				return new Promise((resolve) => {
					const script = document.createElement('script');
					script.src = src;
					script.textContent = "log('never')";
					script.onload = () => resolve(log('load', name));
					script.onerror = () => resolve(log('error', name));
					document.body.append(script);
				});
			}
			insert('existing', 'a.js')
				.then(() => insert('missing', 'missing.js'))
				.then(() => insert('empty', ''));
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['a', 'load existing', 'error missing', 'error empty'],
		},

		// document.currentScript

		{
			id: 'current-script-src',
			title: 'document.currentScript.src is the absolute URL from which the script was loaded',
			spec: `${HTML}scripting.html#attr-script-src`,
			html: `<!doctype html>
<html>
	<body>
		<script src="js/parser.js"></script>
		<script>
			const script = document.createElement('script');
			script.src = 'js/dynamic.js';
			document.body.append(script);
		</script>
	</body>
</html>`,
			files: {
				'js/parser.js': `log(new URL(document.currentScript.src).pathname);`,
				'js/dynamic.js': `log(new URL(document.currentScript.src).pathname);`,
			},
			expected: [
				'/script-execution/current-script-src/js/parser.js',
				'/script-execution/current-script-src/js/dynamic.js',
			],
		},
		{
			id: 'current-script-src-with-base-element',
			title: 'document.currentScript.src takes the base element of the page into account',
			spec: `${HTML}scripting.html#attr-script-src`,
			html: `<!doctype html>
<html>
	<head>
		<base href="assets/" />
	</head>
	<body>
		<script src="a.js"></script>
	</body>
</html>`,
			files: {
				'a.js': `log('loaded without the base element', new URL(document.currentScript.src).pathname);`,
				'assets/a.js': `log(new URL(document.currentScript.src).pathname);`,
			},
			expected: ['/script-execution/current-script-src-with-base-element/assets/a.js'],
		},
		{
			id: 'current-script-element',
			title: 'document.currentScript is the running script, at its place in the document',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<div id="parent">
			<script id="inline">
				log(document.currentScript.id, document.currentScript === document.getElementById('inline'));
				const added = document.createElement('i');
				document.currentScript.after(added);
				log(document.currentScript.parentNode.id, added.previousSibling === document.currentScript);
			</script>
			<script id="external" src="a.js"></script>
		</div>
		<script>
			document.currentScript.remove();
			log('removed', document.currentScript.isConnected);
		</script>
	</body>
</html>`,
			files: {
				'a.js': `log(document.currentScript.id, document.currentScript === document.getElementById('external'));`,
			},
			expected: ['inline true', 'parent true', 'external true', 'removed false'],
		},
		{
			id: 'current-script-nested',
			title: 'document.currentScript is the outer script again after an inserted script has run',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script id="outer">
			const inner = document.createElement('script');
			inner.id = 'inner';
			inner.textContent = 'log(document.currentScript.id, document.currentScript === inner)';
			log(document.currentScript.id);
			document.body.append(inner);
			log(document.currentScript.id);
		</script>
	</body>
</html>`,
			expected: ['outer', 'inner true', 'outer'],
		},
		{
			id: 'current-script-removed-element',
			title: 'document.currentScript is the running script, even if it was removed before it ran',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var script = document.createElement('script');
			script.src = 'a.js';
			document.body.append(script);
			script.remove();
		</script>
	</body>
</html>`,
			files: { 'a.js': `log(document.currentScript === script, script.isConnected);` },
			expected: ['true false'],
		},
		{
			id: 'current-script-removed-parent',
			title: 'document.currentScript is still the script after it has removed the link that it is in',
			spec: `${HTML}dom.html#dom-document-currentscript`,
			html: `<!doctype html>
<html>
	<body>
		<a href="#target" id="link">link
			<script id="script">
				document.getElementById('link').remove();
				log(document.currentScript?.id);
			</script>
		</a>
	</body>
</html>`,
			expected: ['script'],
		},
		{
			id: 'current-script-null',
			title: 'document.currentScript is null in modules, timers and event listeners',
			spec: `${HTML}dom.html#dom-document-currentscript`,
			html: `<!doctype html>
<html>
	<body>
		<script type="module">
			log('module', document.currentScript);
			setTimeout(() => {
				log('timer', document.currentScript);
				document.body.click();
			});
		</script>
		<script>
			document.body.addEventListener('click', () => log('listener', document.currentScript));
			log('classic', document.currentScript.localName);
		</script>
	</body>
</html>`,
			expected: ['classic script', 'module null', 'timer null', 'listener null'],
		},
		{
			id: 'current-script-in-timer',
			title: 'document.currentScript is null in timers, even the first one after the script',
			spec: `${HTML}dom.html#dom-document-currentscript`,
			html: `<!doctype html>
<html>
	<body>
		<script id="timers">
			log(document.currentScript.id);
			setTimeout(() => log(document.currentScript));
			setTimeout(() => log(document.currentScript), 1);
		</script>
	</body>
</html>`,
			expected: ['timers', 'null', 'null'],
		},
		{
			id: 'current-script-in-microtask',
			title: 'document.currentScript is still the script in the microtasks that run right after it',
			spec: `${HTML}webappapis.html#clean-up-after-running-script`,
			html: `<!doctype html>
<html>
	<body>
		<script id="inline">
			queueMicrotask(() => log('microtask', document.currentScript?.id));
			log('script', document.currentScript.id);
		</script>
	</body>
</html>`,
			expected: ['script inline', 'microtask inline'],
		},

		// load and error events

		{
			id: 'script-onload-attribute-blocking',
			title: 'The onload attribute of a script in the HTML runs once, with the script as this',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
		</script>
		<script
			id="external"
			src="a.js"
			onload="log('onload', typeof pageGlobal, this === document.getElementById('external'))"
		></script>
		<script>
			log('next');
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['a', 'onload number true', 'next'],
		},
		{
			id: 'script-onload-attribute-async-defer-module',
			title: 'The onload attribute of async, defer and module scripts runs once, with the script as this',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			var pageGlobal = 1;
		</script>
		<script
			defer
			id="defer"
			src="a.js"
			onload="log('onload', this.id, typeof pageGlobal, this === document.getElementById(this.id))"
		></script>
		<script
			type="module"
			id="module"
			src="a.js?module"
			onload="log('onload', this.id, typeof pageGlobal, this === document.getElementById(this.id))"
		></script>
		<script
			async
			id="async"
			src="slow.js"
			onload="log('onload', this.id, typeof pageGlobal, this === document.getElementById(this.id))"
		></script>
	</head>
	<body></body>
</html>`,
			files: { 'a.js': `log('run');`, 'slow.js': { body: `log('run');`, delay: 300 } },
			expected: [
				'run',
				'onload defer number true',
				'run',
				'onload module number true',
				'run',
				'onload async number true',
			],
			settle: 500,
		},
		{
			id: 'script-onload-attribute-dynamic',
			title: 'The onload attribute of a created script runs once, with the script as this',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var script = document.createElement('script');
			script.setAttribute('onload', "log('onload', typeof script, this === window.script)");
			script.src = 'a.js';
			document.body.append(script);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['a', 'onload object true'],
		},
		{
			id: 'script-onerror-attribute',
			title: 'The onerror attribute of a script that cannot be fetched runs once, with the script as this',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
		</script>
		<script
			id="missing"
			src="missing.js"
			onerror="log('onerror', typeof pageGlobal, this === document.getElementById('missing'))"
		></script>
		<script>
			var script = document.createElement('script');
			script.setAttribute('onerror', "log('onerror dynamic', typeof script, this === window.script)");
			script.src = 'missing-too.js';
			document.body.append(script);
			log('next');
		</script>
	</body>
</html>`,
			expected: ['onerror number true', 'next', 'onerror dynamic object true'],
		},
		{
			id: 'script-load-event',
			title: 'load is a trusted event that fires on the script and does not bubble',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.src = 'a.js';
			script.onload = (event) => log('onload', event.target === script, event.currentTarget === script);
			script.addEventListener('load', (event) => {
				log('listener', event.type, event instanceof Event);
				log('isTrusted', event.isTrusted);
				log('bubbles', event.bubbles, 'cancelable', event.cancelable);
			});
			document.body.addEventListener('load', () => log('never, because it does not bubble'));
			document.body.append(script);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['a', 'onload true true', 'listener load true', 'isTrusted true', 'bubbles false cancelable false'],
			// Firefox makes the event cancelable
			native: {
				firefox: ['a', 'onload true true', 'listener load true', 'isTrusted true', 'bubbles false cancelable true'],
			},
		},
		{
			id: 'script-error-event',
			title: 'error is a trusted event that fires on a script that cannot be fetched, and does not bubble',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.src = 'missing.js';
			script.onerror = (event) => log('onerror', event.target === script, event.currentTarget === script);
			script.addEventListener('error', (event) => {
				log('listener', event.type, event instanceof Event, event instanceof ErrorEvent);
				log('isTrusted', event.isTrusted);
				log('bubbles', event.bubbles, 'cancelable', event.cancelable);
			});
			window.addEventListener('error', () => log('never, because it does not bubble'));
			document.body.append(script);
		</script>
	</body>
</html>`,
			expected: ['onerror true true', 'listener error true false', 'isTrusted true', 'bubbles false cancelable false'],
		},
		{
			id: 'script-load-error-events-captured',
			title: 'Capturing listeners see the error event of a script on window, and its load event on document',
			spec: `${DOM}#concept-event-dispatch`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function capture(target, name, type) {
				target.addEventListener(
					type,
					(event) => {
						if (event.target.localName === 'script') log(name, type, event.target.id);
					},
					true
				);
			}
			capture(window, 'window', 'error');
			capture(document, 'document', 'error');
			// load events don't propagate to window
			capture(window, 'window', 'load');
			capture(document, 'document', 'load');
		</script>
		<script id="missing" src="missing.js"></script>
		<script id="existing" src="a.js"></script>
	</body>
</html>`,
			files: { 'a.js': `log('a');` },
			expected: ['window error missing', 'document error missing', 'a', 'document load existing'],
		},
		{
			id: 'script-load-event-timing',
			title: 'load fires right after the script and its microtasks, before any other task',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.src = 'a.js';
			script.onload = () => log('load');
			document.body.append(script);
		</script>
	</body>
</html>`,
			files: {
				'a.js': `setTimeout(() => log('timer'));
Promise.resolve().then(() => log('microtask'));
log('a');`,
			},
			expected: ['a', 'microtask', 'load', 'timer'],
		},

		// several nodes inserted at once

		{
			id: 'script-removes-later-script-of-same-insertion',
			title: 'A script does not run if an earlier script of the same insertion removes it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<div id="target"></div>
		<script>
			function createScript(code) {
				const script = document.createElement('script');
				script.textContent = code;
				return script;
			}
			var later = createScript("log('never')");
			document.body.append(createScript("log('remove()'); later.remove();"), later);

			const target = document.getElementById('target');
			target.append(
				createScript("log('replaceChildren()'); document.getElementById('target').replaceChildren();"),
				createScript("log('never')")
			);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['remove()', 'replaceChildren()', 'end'],
			// Firefox decides that a script runs when it is inserted, not when its turn comes
			native: { firefox: ['remove()', 'never', 'replaceChildren()', 'never', 'end'] },
		},
		{
			id: 'script-and-iframe-in-same-insertion',
			title: 'A script runs before the iframe that follows it in the same insertion gets its window',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var iframe = document.createElement('iframe');
			function createScript(name) {
				const script = document.createElement('script');
				script.textContent = "log('" + name + "', iframe.isConnected, iframe.contentWindow !== null)";
				return script;
			}
			document.body.append(createScript('before'), iframe, createScript('after'));
		</script>
	</body>
</html>`,
			expected: ['before true false', 'after true true'],
			// Firefox creates the window before it runs any script of the insertion
			native: { firefox: ['before true true', 'after true true'] },
		},
		{
			id: 'script-and-style-in-same-insertion',
			title: 'A script sees the style sheet of the style element that follows it in the same insertion',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.textContent = "log('style sheet', style.sheet !== null)";
			var style = document.createElement('style');
			style.textContent = 'p { color: red; }';
			document.body.append(script, style);
		</script>
	</body>
</html>`,
			expected: ['style sheet true'],
			// Firefox creates the style sheet only after the script
			native: { firefox: ['style sheet false'] },
		},

		// run once

		{
			id: 'executed-script-reinserted',
			title: 'A script that already ran does not run again when it is moved, inserted again or changed',
			spec: `${HTML}scripting.html#already-started`,
			html: `<!doctype html>
<html>
	<body>
		<script id="in-html">
			log('in the HTML');
		</script>
		<script>
			const created = document.createElement('script');
			created.textContent = "log('created')";
			document.body.append(created);

			for (const script of [document.getElementById('in-html'), created]) {
				document.head.append(script);
				script.remove();
				script.textContent = "log('never')";
				document.body.append(script);
				script.src = 'a.js';
			}
			setTimeout(() => log('end'), 300);
		</script>
	</body>
</html>`,
			files: { 'a.js': `log('never');` },
			expected: ['in the HTML', 'created', 'end'],
		},
		{
			id: 'executed-script-cloned',
			title: 'A clone of a script that already ran does not run, also with other text',
			spec: `${HTML}scripting.html#already-started`,
			html: `<!doctype html>
<html>
	<body>
		<div id="parent">
			<script id="in-html">
				log('in the HTML');
			</script>
		</div>
		<script>
			const created = document.createElement('script');
			created.textContent = "log('created')";
			document.body.append(created);

			for (const script of [document.getElementById('in-html'), created]) {
				document.body.append(script.cloneNode(true));
				const clone = script.cloneNode();
				clone.textContent = "log('never')";
				document.body.append(clone);
			}
			document.body.append(document.getElementById('parent').cloneNode(true));
			log('end');
		</script>
	</body>
</html>`,
			expected: ['in the HTML', 'created', 'end'],
		},
		{
			id: 'unstarted-script-cloned',
			title: 'A clone made before the script ran runs on its own',
			spec: `${HTML}scripting.html#already-started`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.id = 'original';
			script.textContent = 'log(document.currentScript.id)';
			const clone = script.cloneNode(true);
			clone.id = 'clone';
			document.body.append(script, clone);
			document.body.append(script, clone);
			log('end');
		</script>
	</body>
</html>`,
			expected: ['original', 'clone', 'end'],
		},

		// scripts parsed by script

		{
			id: 'inner-html-scripts-inert',
			title: 'Scripts parsed by innerHTML, outerHTML or insertAdjacentHTML() never run, also when moved or cloned',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-innerhtml`,
			html: `<!doctype html>
<html>
	<body>
		<div id="target"><i></i></div>
		<script>
			const target = document.getElementById('target');
			target.firstChild.outerHTML = "<script>log('outerHTML')<\\/script>";
			target.insertAdjacentHTML('beforeend', "<script>log('insertAdjacentHTML')<\\/script>");
			const detached = document.createElement('div');
			detached.innerHTML = "<script>log('innerHTML')<\\/script><script><\\/script>";
			target.append(...detached.children);
			log('parsed', target.children.length);

			for (const script of [...target.children]) {
				document.body.append(script);
				document.body.append(script.cloneNode(true));
				script.textContent = "log('never')";
			}
			log('end');
		</script>
	</body>
</html>`,
			expected: ['parsed 4', 'end'],
		},
		{
			id: 'dom-parser-scripts-inert',
			title: 'Scripts parsed by DOMParser never run, also when inserted into the page',
			spec: `${HTML}dynamic-markup-insertion.html#dom-domparser-parsefromstring`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const html = "<script>log('never')<\\/script><script>log('never')<\\/script>";
			const parsed = new DOMParser().parseFromString(html, 'text/html');
			const [first, second] = parsed.querySelectorAll('script');
			document.body.append(first);
			document.body.append(document.importNode(second, true));

			const copy = document.createElement('script');
			copy.textContent = "log('new script')";
			document.body.append(copy);
		</script>
	</body>
</html>`,
			expected: ['new script'],
		},
		{
			id: 'parse-html-unsafe-scripts-inert',
			title: 'Scripts parsed by Document.parseHTMLUnsafe() never run, also when inserted into the page',
			spec: `${HTML}dynamic-markup-insertion.html#dom-parsehtmlunsafe`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const parsed = Document.parseHTMLUnsafe("<script>log('never')<\\/script>");
			const script = parsed.querySelector('script');
			document.body.append(script);
			log('inserted', script.isConnected);
		</script>
	</body>
</html>`,
			expected: ['inserted true'],
		},
		{
			id: 'script-connected-in-document-without-window',
			title: 'A script that was inserted into a document without a window is used up, and does not run in the page',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.textContent = "log('never')";
			document.implementation.createHTMLDocument().body.append(script);
			document.body.append(script);
			log('inserted', script.isConnected);
		</script>
	</body>
</html>`,
			expected: ['inserted true'],
		},
		{
			id: 'contextual-fragment-scripts',
			title: 'Scripts parsed by Range.createContextualFragment() run when the document fragment is inserted',
			spec: `${HTML}dynamic-markup-insertion.html#dom-range-createcontextualfragment`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			var pageGlobal = 1;
			const html =
				"<script>log('first', typeof pageGlobal)<\\/script><p><script>log('second', typeof pageGlobal)<\\/script></p>";
			const fragment = document.createRange().createContextualFragment(html);
			log('parsed');
			document.body.append(fragment);
			log('after');
		</script>
	</body>
</html>`,
			expected: ['parsed', 'first number', 'second number', 'after'],
		},

		// scripts that are removed or moved to another document before they run

		{
			id: 'external-script-removed-while-loading',
			title: 'An external script that is removed while it loads still runs and fires load',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<script async id="in-html" src="a.js"></script>
		<script>
			const inHtml = document.getElementById('in-html');
			inHtml.onload = () => {
				log('load in-html', inHtml.isConnected);

				const created = document.createElement('script');
				created.id = 'created';
				created.src = 'b.js';
				created.onload = () => log('load created', created.isConnected);
				document.body.append(created);
				created.remove();
				log('removed');
			};
			inHtml.remove();
			log('removed');
		</script>
	</body>
</html>`,
			files: {
				'a.js': { body: `log(document.currentScript.id);`, delay: 150 },
				'b.js': { body: `log(document.currentScript.id);`, delay: 100 },
			},
			expected: ['removed', 'in-html', 'load in-html false', 'removed', 'created', 'load created false'],
		},
		{
			id: 'external-script-moved-to-iframe-while-loading',
			title: 'An external script that is moved to the document of an iframe while it loads does not run',
			spec: `${HTML}scripting.html#preparation-time-document`,
			html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<script>
			const script = document.createElement('script');
			script.src = 'a.js';
			script.onload = () => log('load');
			script.onerror = () => log('error');
			document.body.append(script);
			document.querySelector('iframe').contentDocument.body.append(script);
			log('moved');
			setTimeout(() => log('end'), 700);
		</script>
	</body>
</html>`,
			files: { 'a.js': { body: `log('never');`, delay: 100 } },
			expected: ['moved', 'end'],
			settle: 700,
			// Firefox doesn't run the script either, but fires error
			native: { firefox: ['moved', 'error', 'end'] },
		},
		{
			id: 'external-script-moved-to-document-without-window-while-loading',
			title: 'An external script that is moved to a document without a window while it loads does not run',
			spec: `${HTML}scripting.html#preparation-time-document`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const script = document.createElement('script');
			script.src = 'a.js';
			script.onload = () => log('load');
			script.onerror = () => log('error');
			document.body.append(script);
			document.implementation.createHTMLDocument().body.append(script);
			log('moved');
			setTimeout(() => log('end'), 700);
		</script>
	</body>
</html>`,
			files: { 'a.js': { body: `log('never');`, delay: 100 } },
			expected: ['moved', 'end'],
			settle: 700,
			// Firefox doesn't run the script either, but fires error
			native: { firefox: ['moved', 'error', 'end'] },
		},
		{
			id: 'external-script-moved-to-iframe-and-back-while-loading',
			title: 'An external script that is moved to another document and back while it loads runs',
			spec: `${HTML}scripting.html#preparation-time-document`,
			html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<script>
			var pageGlobal = 1;
			const script = document.createElement('script');
			script.src = 'a.js';
			script.onload = () => log('load');
			document.body.append(script);
			document.querySelector('iframe').contentDocument.body.append(script);
			document.body.append(script);
			log('moved back');
		</script>
	</body>
</html>`,
			files: { 'a.js': { body: `log('a', typeof pageGlobal);`, delay: 150 } },
			expected: ['moved back', 'a number', 'load'],
		},
		{
			id: 'parser-script-moved-to-iframe-before-end-tag',
			title: 'A script in the HTML that is moved to another document before its end tag is parsed does not run',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: `<!doctype html>
<html>
	<body>
		<iframe></iframe>
		<script>
			// microtasks run right before a script in the HTML is prepared
			const observer = new MutationObserver(() => {
				const script = document.getElementById('moved');
				if (!script) return;
				observer.disconnect();
				document.querySelector('iframe').contentDocument.body.append(script);
				log('moved');
			});
			observer.observe(document.body, { childList: true });
		</script>
		<script id="moved">
			log('never');
		</script>
		<script>
			log('next');
		</script>
	</body>
</html>`,
			expected: ['moved', 'next'],
			// WebKit runs the script in the iframe
			native: { webkit: ['moved', 'child:never', 'next'] },
		},
	],
	untested: [
		{
			id: 'current-script-src-on-other-host-path',
			title: 'document.currentScript.src of a relative script, if the fragment has another URL than the app shell',
			spec: `${HTML}scripting.html#attr-script-src`,
			reason:
				'The matrix loads the app shell and the fragment from the same path, so a relative URL resolves the same way in both. current-script-src-with-base-element covers the closest thing: a base URL of the fragment that differs from the one of the app shell.',
			prediction: `Differs: the script loads from the right URL, but \`document.currentScript\` is an element of the app shell's document, so its \`src\` property resolves against the URL of the app shell. For \`<web-fragment src="/frag/">\` on /shell/x, rel.js reports /shell/rel.js instead of /frag/rel.js.`,
		},
	],
};
