import type { CaseGroup } from '../types';

const DOM = 'https://dom.spec.whatwg.org/';
const HTML = 'https://html.spec.whatwg.org/multipage/';

/** A whole page around the given content of its body, which is indented for this file. */
const page = (body: string) => `<!doctype html>
<html>
	<head></head>
	<body>${body.replaceAll('\n\t\t\t\t', '\n\t\t').trimEnd()}
	</body>
</html>`;

/** Defines createScript(code) in a page: it makes an inline classic script that hasn't run yet. */
const CREATE_SCRIPT = `const createScript = (code) => {
				const script = document.createElement('script');
				script.textContent = code;
				return script;
			};`.replaceAll('\n\t\t\t', '\n\t\t\t\t\t');

export const domInsertion: CaseGroup = {
	group: 'DOM APIs that insert or copy scripts',
	cases: [
		// Methods of nodes
		{
			id: 'insert-node-methods',
			title: 'appendChild, insertBefore and replaceChild run an inline script before they return',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"><p>old</p></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');

					target.appendChild(createScript("log('appendChild', this === window)"));
					log('after appendChild');

					target.insertBefore(createScript("log('insertBefore')"), target.firstChild);
					log('after insertBefore');

					const old = target.querySelector('p');
					const returned = target.replaceChild(createScript("log('replaceChild')"), old);
					log('after replaceChild', returned === old);
				</script>
			`),
			expected: [
				'appendChild true',
				'after appendChild',
				'insertBefore',
				'after insertBefore',
				'replaceChild',
				'after replaceChild true',
			],
		},
		{
			id: 'insertbefore-requires-second-argument',
			title: 'insertBefore with one argument throws a TypeError, and the script does not run',
			spec: `${DOM}#dom-node-insertbefore`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');

					try {
						target.insertBefore(createScript("log('script')"));
					} catch (error) {
						log(error.name, error instanceof TypeError);
					}
				</script>
			`),
			expected: ['TypeError true'],
		},
		{
			id: 'insert-parentnode-methods',
			title: 'append, prepend and replaceChildren insert all nodes first, then run the scripts in tree order',
			spec: `${DOM}#dom-parentnode-append`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const first = (name) => createScript("log('" + name + " 1', target.textContent.includes('late'))");
					const second = (name) => createScript("log('" + name + " 2')");

					for (const method of ['append', 'prepend', 'replaceChildren']) {
						target.textContent = '';
						target[method](first(method), 'text', second(method), 'late');
						log('after', method);
					}
				</script>
			`),
			expected: [
				'append 1 true',
				'append 2',
				'after append',
				'prepend 1 true',
				'prepend 2',
				'after prepend',
				'replaceChildren 1 true',
				'replaceChildren 2',
				'after replaceChildren',
			],
		},
		{
			id: 'insert-childnode-methods-of-element',
			title: 'before, after and replaceWith of an element run the scripts that they insert before they return',
			spec: `${DOM}#dom-childnode-before`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');

					target.before(createScript("log('before 1')"), 'text', createScript("log('before 2')"));
					log('after before');
					target.after(createScript("log('after 1')"), 'text', createScript("log('after 2')"));
					log('after after');
					target.replaceWith(createScript("log('replaceWith 1')"), 'text', createScript("log('replaceWith 2')"));
					log('after replaceWith', target.isConnected);
				</script>
			`),
			expected: [
				'before 1',
				'before 2',
				'after before',
				'after 1',
				'after 2',
				'after after',
				'replaceWith 1',
				'replaceWith 2',
				'after replaceWith false',
			],
		},
		{
			id: 'insert-childnode-methods-of-text-and-comment',
			title: 'before, after and replaceWith of text nodes and comments run the scripts that they insert',
			spec: `${DOM}#interface-childnode`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');

					for (const node of [document.createTextNode('text'), document.createComment('comment')]) {
						target.append(node);
						node.before(createScript("log('before')"));
						node.after(createScript("log('after')"));
						node.replaceWith(createScript("log('replaceWith')"));
						log(node.nodeName);
					}
				</script>
			`),
			expected: ['before', 'after', 'replaceWith', '#text', 'before', 'after', 'replaceWith', '#comment'],
		},
		{
			id: 'insert-adjacent-element',
			title: 'insertAdjacentElement runs the inserted script at each of the four positions',
			spec: `${DOM}#dom-element-insertadjacentelement`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');

					for (const position of ['beforebegin', 'afterbegin', 'beforeend', 'afterend']) {
						target.insertAdjacentElement(position, createScript("log('" + position + "')"));
					}
					log('end');
				</script>
			`),
			expected: ['beforebegin', 'afterbegin', 'beforeend', 'afterend', 'end'],
		},
		{
			id: 'insert-subtree-with-scripts',
			title: 'Scripts in a detached element run in tree order when the element is inserted, not before',
			spec: `${DOM}#concept-node-post-connection-ext`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const parent = document.createElement('div');
					const nested = document.createElement('p');
					nested.append(createScript("log('nested')"));
					parent.append(createScript("log('first')"), nested, createScript("log('last')"));
					log('detached');

					document.getElementById('target').append(parent);
					log('inserted');
				</script>
			`),
			expected: ['detached', 'first', 'nested', 'last', 'inserted'],
		},
		{
			id: 'insert-table-setters',
			title: 'Setting caption, tHead and tFoot of a table runs the scripts in the new section',
			spec: `${HTML}tables.html#dom-table-thead`,
			html: page(`
				<table id="table"></table>
				<script>
					${CREATE_SCRIPT}
					const table = document.getElementById('table');
					const withScript = (name) => {
						const element = document.createElement(name);
						element.append(createScript("log('" + name + "')"));
						return element;
					};

					table.caption = withScript('caption');
					table.tHead = withScript('thead');
					table.tFoot = withScript('tfoot');
					log('end');
				</script>
			`),
			expected: ['caption', 'thead', 'tfoot', 'end'],
		},
		{
			id: 'insert-select-options',
			title: 'select.add, options.add and options[index] = option run a script in the inserted option',
			spec: `${HTML}common-dom-interfaces.html#dom-htmloptionscollection-add`,
			html: page(`
				<select id="select"></select>
				<script>
					${CREATE_SCRIPT}
					const select = document.getElementById('select');
					const optionWithScript = (name) => {
						const option = document.createElement('option');
						option.append(createScript("log('" + name + "')"));
						return option;
					};

					select.add(optionWithScript('select.add'));
					select.options.add(optionWithScript('options.add'));
					select.options[0] = optionWithScript('options[0]');
					log('end');
				</script>
			`),
			expected: ['select.add', 'options.add', 'options[0]', 'end'],
		},
		{
			id: 'document-body-setter',
			title: 'Setting document.body replaces the body, and runs the scripts in the new one',
			spec: `${HTML}dom.html#dom-document-body`,
			html: page(`
				<script>
					${CREATE_SCRIPT}
					const body = document.createElement('body');
					body.append(createScript("log('script')"));

					document.body = body;
					log('after', document.body === body);
				</script>
			`),
			expected: ['script', 'after true'],
		},
		{
			id: 'document-replacechild-root',
			title: 'document.replaceChild replaces the root element, and runs the scripts in the new one',
			spec: `${DOM}#concept-node-replace`,
			html: page(`
				<script>
					${CREATE_SCRIPT}
					const root = document.createElement('html');
					root.append(createScript("log('script')"));

					document.replaceChild(root, document.documentElement);
					log('after', document.documentElement === root);
				</script>
			`),
			expected: ['script', 'after true'],
		},
		{
			id: 'document-replacechildren-root',
			title: 'document.replaceChildren replaces the root element, and runs the scripts in the new one',
			spec: `${DOM}#dom-parentnode-replacechildren`,
			html: page(`
				<script>
					${CREATE_SCRIPT}
					const root = document.createElement('html');
					root.append(createScript("log('script')"));

					try {
						document.replaceChildren(root);
					} catch (error) {
						log(error.name);
					}
					log('after', document.documentElement === root);
				</script>
			`),
			expected: ['script', 'after true'],
			// they don't implement yet that the children that will be replaced are left out of the validity check
			native: {
				chromium: ['HierarchyRequestError', 'after false'],
				firefox: ['HierarchyRequestError', 'after false'],
			},
		},
		{
			id: 'document-append-second-root',
			title: 'Appending a second root element to the document throws, and its scripts do not run',
			spec: `${DOM}#concept-node-ensure-pre-insertion-validity`,
			html: page(`
				<script>
					${CREATE_SCRIPT}
					const root = document.createElement('html');
					root.append(createScript("log('script')"));

					for (const method of ['appendChild', 'append']) {
						try {
							document[method](root);
							log('inserted');
						} catch (error) {
							log(method, error.name);
						}
					}
				</script>
			`),
			expected: ['appendChild HierarchyRequestError', 'append HierarchyRequestError'],
		},

		// Ranges
		{
			id: 'range-insertnode-fragment',
			title: 'Range.insertNode runs the scripts of a DocumentFragment in tree order',
			spec: `${DOM}#dom-range-insertnode`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const fragment = document.createDocumentFragment();
					fragment.append(createScript("log('first')"), createScript("log('second')"));

					const range = document.createRange();
					range.selectNodeContents(document.getElementById('target'));
					range.insertNode(fragment);
					log('after');
				</script>
			`),
			expected: ['first', 'second', 'after'],
		},
		{
			id: 'range-surroundcontents-with-script',
			title: 'Range.surroundContents with an empty script as the new parent runs the surrounded text',
			spec: `${DOM}#dom-range-surroundcontents`,
			html: page(`
				<div id="target">log('surrounded')</div>
				<script>
					const range = document.createRange();
					range.selectNodeContents(document.getElementById('target'));
					range.surroundContents(document.createElement('script'));
					log('after');
				</script>
			`),
			expected: ['surrounded', 'after'],
		},
		{
			id: 'range-surroundcontents-around-script',
			title: 'Range.surroundContents runs a script in the surrounded content if it has not run yet',
			spec: `${DOM}#dom-range-surroundcontents`,
			html: page(`
				<div id="target"><script type="text/plain">log('script')</script></div>
				<script>
					const target = document.getElementById('target');
					target.firstChild.type = 'text/javascript';

					const range = document.createRange();
					range.selectNodeContents(target);
					range.surroundContents(document.createElement('p'));
					log('after', target.innerHTML.startsWith('<p><script'));
				</script>
			`),
			expected: ['script', 'after true'],
		},
		{
			id: 'range-insertnode-text-into-script',
			title: 'Range.insertNode runs an empty script in the page when it inserts text into it',
			spec: `${DOM}#concept-range-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					const script = document.createElement('script');
					document.getElementById('target').append(script);

					const range = document.createRange();
					range.selectNodeContents(script);
					range.insertNode(document.createTextNode("log('script')"));
					log('after');
				</script>
			`),
			expected: ['script', 'after'],
		},
		{
			id: 'range-contents-of-executed-script',
			title: 'Range.cloneContents and extractContents keep that a script has already run',
			spec: `${DOM}#dom-range-extractcontents`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					target.append(createScript("log('script')"));

					const range = document.createRange();
					range.selectNodeContents(target);
					target.append(range.cloneContents());
					log('cloned', target.children.length);

					range.selectNodeContents(target);
					target.append(range.extractContents());
					log('extracted', target.children.length);
				</script>
			`),
			expected: ['script', 'cloned 2', 'extracted 2'],
		},
		{
			id: 'range-contents-of-activated-data-block',
			title: 'A data block that became a script runs when its cloned or extracted copy is inserted',
			spec: `${DOM}#dom-range-extractcontents`,
			html: page(`
				<div id="target"><script type="text/plain">log('script')</script></div>
				<script>
					const target = document.getElementById('target');
					target.firstChild.type = 'text/javascript';

					const range = document.createRange();
					range.selectNodeContents(target);
					const clone = range.cloneContents();
					const extracted = range.extractContents();
					log('detached');

					target.append(clone);
					log('clone inserted');
					target.append(extracted);
					log('extracted inserted');
				</script>
			`),
			expected: ['detached', 'script', 'clone inserted', 'script', 'extracted inserted'],
		},
		{
			id: 'contextual-fragment-external-scripts',
			title: 'External scripts from createContextualFragment are async: they run as soon as each is fetched',
			spec: `${HTML}scripting.html#script-force-async`,
			html: page(`
				<div id="target"></div>
				<script>
					const fragment = document.createRange().createContextualFragment(\`
						<script src="slow.js"><\\/script>
						<script src="fast.js"><\\/script>
						<script>log('inline')<\\/script>
					\`);
					log('parsed', fragment.querySelector('script').async);

					document.getElementById('target').append(fragment);
					log('inserted');
				</script>
			`),
			files: { 'slow.js': { body: `log('slow')`, delay: 400 }, 'fast.js': `log('fast')` },
			expected: ['parsed true', 'inline', 'inserted', 'fast', 'slow'],
		},
		{
			id: 'contextual-fragment-new-range',
			title: 'Scripts from createContextualFragment of a new Range() run when they are inserted',
			spec: `${DOM}#dom-range-range`,
			html: page(`
				<div id="target"></div>
				<script>
					const fragment = new Range().createContextualFragment("<script>log('script')<\\/script>");
					log('parsed');

					document.getElementById('target').append(fragment);
					log('inserted');
				</script>
			`),
			expected: ['parsed', 'script', 'inserted'],
		},

		// Fragments, imported and cloned scripts
		{
			id: 'new-documentfragment',
			title: 'Scripts in a new DocumentFragment() run when it is inserted',
			spec: `${DOM}#dom-documentfragment-documentfragment`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const fragment = new DocumentFragment();
					fragment.append(createScript("log('first')"), createScript("log('second')"));

					document.getElementById('target').append(fragment);
					log('inserted');
				</script>
			`),
			expected: ['first', 'second', 'inserted'],
		},
		{
			id: 'importnode-template-content',
			title: 'Scripts in imported template content run on insertion, also ones added to the imported copy',
			spec: `${DOM}#dom-document-importnode`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const template = document.createElement('template');
					template.content.append(createScript("log('imported')"));

					const copy = document.importNode(template.content, true);
					copy.append(createScript("log('added')"));
					log('detached');

					document.getElementById('target').append(copy);
					log('inserted');
				</script>
			`),
			expected: ['detached', 'imported', 'added', 'inserted'],
		},
		{
			id: 'adoptnode',
			title: 'An adopted script runs when it is inserted, unless it has run before',
			spec: `${DOM}#dom-document-adoptnode`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('script')");

					target.append(document.adoptNode(script));
					log('inserted');

					log(document.adoptNode(script) === script, script.isConnected);
					target.append(script);
					log('inserted again');
				</script>
			`),
			expected: ['script', 'inserted', 'true false', 'inserted again'],
		},
		{
			id: 'clone-of-script-after-failed-insertion',
			title: 'A failed insertion does not start a script, so its clone still runs',
			spec: `${HTML}scripting.html#already-started`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('clone')");

					try {
						target.insertBefore(script, document.createElement('p'));
					} catch (error) {
						log(error.name);
					}
					target.append(script.cloneNode(true));
					log('inserted');
				</script>
			`),
			expected: ['NotFoundError', 'clone', 'inserted'],
		},
		{
			id: 'clone-of-later-script-in-same-insertion',
			title: 'A script can clone and run a later script of the same insertion, whose turn has not come yet',
			spec: `${HTML}scripting.html#already-started`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const later = createScript("log('later', document.currentScript.id)");
					later.id = 'original';

					const earlier = createScript(\`
						const clone = later.cloneNode(true);
						clone.id = 'clone';
						target.append(clone);
						log('earlier');
					\`);
					target.append(earlier, later);
				</script>
			`),
			expected: ['later clone', 'earlier', 'later original'],
			// prepares all scripts of an insertion before it runs the first one, so the clone copies already started
			native: { firefox: ['earlier', 'later original'] },
		},
		{
			id: 'reinsert-executed-with-new-text',
			title: 'A script that has run does not run again when it is moved, or gets new text',
			spec: `${HTML}scripting.html#already-started`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('script')");
					target.append(script);

					script.textContent = "log('new text')";
					script.remove();
					target.append(script);
					script.textContent = "log('newer text')";
					log('end');
				</script>
			`),
			expected: ['script', 'end'],
		},
		{
			id: 'failed-insertion-then-new-text',
			title: 'A script runs the text that it has when it is inserted, not the text of an earlier failed insertion',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('old text')");

					try {
						target.insertBefore(script, document.createElement('p'));
					} catch (error) {
						log(error.name);
					}
					script.textContent = "log('new text')";
					target.append(script);
				</script>
			`),
			expected: ['NotFoundError', 'new text'],
		},
		{
			id: 'failed-insertion-then-new-src',
			title: 'A script loads the src that it has when it is inserted, not the src of an earlier failed insertion',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const script = document.createElement('script');
					script.src = 'old.js';

					try {
						document.createTextNode('text').appendChild(script);
					} catch (error) {
						log(error.name);
					}
					script.src = 'new.js';
					document.getElementById('target').append(script);
				</script>
			`),
			files: { 'old.js': `log('old')`, 'new.js': `log('new')` },
			expected: ['HierarchyRequestError', 'new'],
		},
		{
			id: 'empty-script-reinserted-with-text',
			title: 'An empty script that was in the page runs once it is inserted again with text',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const script = document.createElement('script');
					target.append(script);

					script.remove();
					script.textContent = "log('script')";
					log('detached');
					target.append(script);
					log('inserted');
				</script>
			`),
			expected: ['detached', 'script', 'inserted'],
		},
		{
			id: 'empty-script-reinserted-with-src',
			title: 'An empty script that was in the page is fetched and run once it is inserted again with a src',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const script = document.createElement('script');
					script.onload = () => log('load');
					target.append(script);
					target.append(script);

					script.remove();
					script.src = 'a.js';
					target.append(script);
					log('inserted');
				</script>
			`),
			files: { 'a.js': `log('a')` },
			expected: ['inserted', 'a', 'load'],
		},

		// Several nodes in one insertion
		{
			id: 'fragment-scripts-see-all-nodes',
			title: 'All nodes of a DocumentFragment are in the page before its first script runs',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const late = document.createElement('p');
					late.id = 'late';

					const fragment = document.createDocumentFragment();
					fragment.append(createScript("log('first', !!document.getElementById('late'))"), late);
					fragment.append(createScript("log('second')"));
					document.getElementById('target').append(fragment);
				</script>
			`),
			expected: ['first true', 'second'],
		},
		{
			id: 'fragment-script-throws',
			title: 'An exception in one inserted script fires an error event, and the next script still runs',
			spec: `${HTML}webappapis.html#run-a-classic-script`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					window.addEventListener('error', (event) => log('error event', event.error.message));

					const fragment = document.createDocumentFragment();
					fragment.append(createScript("throw new Error('oops')"), createScript("log('second')"));
					document.getElementById('target').append(fragment);
					log('inserted');
				</script>
			`),
			expected: ['error event oops', 'second', 'inserted'],
		},
		{
			id: 'fragment-earlier-clears-container',
			title: 'A script does not run if an earlier script of the same insertion empties their container',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					target.append(
						createScript("target.innerHTML = ''; log('earlier')"),
						createScript("log('later')"),
					);
					log('inserted', target.childNodes.length);
				</script>
			`),
			expected: ['earlier', 'inserted 0'],
			native: { firefox: ['earlier', 'later', 'inserted 0'] },
		},
		{
			id: 'fragment-earlier-changes-later-text',
			title: 'A script runs the text that an earlier script of the same insertion gave it',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const later = createScript("log('old text')");
					const earlier = createScript(\`
						later.firstChild.data = "log('new text')";
						log('earlier');
					\`);
					document.getElementById('target').append(earlier, later);
				</script>
			`),
			expected: ['earlier', 'new text'],
		},
		{
			id: 'fragment-earlier-changes-later-src',
			title: 'A script loads the src that an earlier script of the same insertion gave it',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const later = document.createElement('script');
					later.src = 'old.js';
					const earlier = createScript("later.src = 'new.js'; log('earlier')");
					document.getElementById('target').append(earlier, later);
				</script>
			`),
			files: { 'old.js': `log('old')`, 'new.js': `log('new')` },
			expected: ['earlier', 'new'],
			native: { firefox: ['earlier', 'old'] },
		},
		{
			id: 'fragment-earlier-changes-later-type',
			title: 'An earlier script of the same insertion can turn a later one into a data block',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const later = createScript("log('later')");
					const earlier = createScript("later.type = 'text/plain'; log('earlier')");
					document.getElementById('target').append(earlier, later);
					log('inserted');
				</script>
			`),
			expected: ['earlier', 'inserted'],
			native: { firefox: ['earlier', 'later', 'inserted'] },
		},
		{
			id: 'fragment-earlier-activates-later-data-block',
			title: 'An earlier script of the same insertion can turn a later data block into a script',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const later = createScript("log('later')");
					later.type = 'text/plain';
					const earlier = createScript("later.type = 'text/javascript'; log('earlier')");
					document.getElementById('target').append(earlier, later);
					log('inserted');
				</script>
			`),
			expected: ['earlier', 'later', 'inserted'],
			native: { firefox: ['earlier', 'inserted'] },
		},
		{
			id: 'fragment-earlier-fills-later-empty',
			title: 'An empty script runs as soon as an earlier script of the same insertion adds text to it',
			spec: `${DOM}#concept-node-children-changed-ext`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const empty = document.createElement('script');
					document.getElementById('target').append(
						createScript("empty.append(\\"log('filled')\\"); log('first')"),
						createScript("log('second')"),
						empty,
					);
				</script>
			`),
			expected: ['filled', 'first', 'second'],
		},
		{
			id: 'fragment-earlier-moves-later',
			title: 'A script runs right away, and only once, when an earlier script of the same insertion moves it',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const later = createScript("log('later')");
					const earlier = createScript("document.body.append(later); log('earlier')");
					document.getElementById('target').append(earlier, later);
					log('inserted');
				</script>
			`),
			expected: ['later', 'earlier', 'inserted'],
			native: { firefox: ['earlier', 'later', 'inserted'] },
		},
		{
			id: 'fragment-earlier-moves-later-to-inert-document',
			title: 'A script that is moved to a document without scripting before its turn never runs',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const inertDocument = document.implementation.createHTMLDocument('');
					const later = createScript("log('later')");
					const earlier = createScript("inertDocument.body.append(later); log('earlier')");
					target.append(earlier, later);

					target.append(later);
					log('moved back', later.isConnected);
				</script>
			`),
			expected: ['earlier', 'moved back true'],
		},
		{
			id: 'fragment-scripts-around-iframe',
			title: 'An iframe has no window for a script before it in the same insertion, but has one for a script after it',
			spec: `${DOM}#concept-node-post-connection-ext`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const iframe = document.createElement('iframe');
					document.getElementById('target').append(
						createScript("log('before', !!iframe.contentWindow)"),
						iframe,
						createScript("log('after', !!iframe.contentWindow)"),
					);
				</script>
			`),
			expected: ['before false', 'after true'],
			native: { firefox: ['before true', 'after true'] },
		},
		{
			id: 'clone-of-ordered-script-is-async',
			title: 'A clone of a script with async = false is async again, so clones run as soon as each is fetched',
			spec: `${HTML}scripting.html#script-force-async`,
			html: page(`
				<div id="target"></div>
				<script>
					const ordered = document.createElement('script');
					ordered.async = false;

					for (const src of ['slow.js', 'fast.js']) {
						const clone = ordered.cloneNode();
						clone.src = src;
						log(ordered.async, clone.async);
						document.getElementById('target').append(clone);
					}
				</script>
			`),
			files: { 'slow.js': { body: `log('slow')`, delay: 400 }, 'fast.js': `log('fast')` },
			expected: ['false true', 'false true', 'fast', 'slow'],
		},
		{
			id: 'nested-insertion-and-self-removal',
			title: 'A script can insert another one, which runs nested, and can remove itself before its sibling runs',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const outer = createScript(\`
						target.append(createScript("log('inner')"));
						log('outer', document.currentScript === outer);
						document.currentScript.remove();
					\`);
					target.append(outer, createScript("log('sibling', outer.isConnected)"));
				</script>
			`),
			expected: ['inner', 'outer true', 'sibling false'],
		},

		// Scripts that are already in the page, and change
		{
			id: 'insertadjacenthtml-into-empty-script',
			title: 'insertAdjacentHTML runs an empty script in the page when it adds text to it',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-insertadjacenthtml`,
			html: page(`
				<div id="target"></div>
				<script>
					const script = document.createElement('script');
					document.getElementById('target').append(script);
					script.insertAdjacentHTML('beforeend', "log('script')");
					log('after');
				</script>
			`),
			expected: ['script', 'after'],
			native: { firefox: ['after'] },
		},
		{
			id: 'empty-script-child-replaced-by-text',
			title: 'An empty script in the page runs when a method replaces its children with text',
			spec: `${DOM}#concept-node-children-changed-ext`,
			html: page(`
				<div id="target"></div>
				<script>
					const scriptWithComment = () => {
						const script = document.createElement('script');
						script.append(document.createComment('comment'));
						document.getElementById('target').append(script);
						return script;
					};

					const first = scriptWithComment();
					first.replaceChild(document.createTextNode("log('replaceChild')"), first.firstChild);
					scriptWithComment().replaceChildren("log('replaceChildren')");
					scriptWithComment().firstChild.replaceWith("log('replaceWith')");
					log('end');
				</script>
			`),
			expected: ['replaceChild', 'replaceChildren', 'replaceWith', 'end'],
		},
		{
			id: 'empty-script-without-text-stays-empty',
			title: 'A comment, an empty text node or an element does not start an empty script, and only the first text runs',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const script = document.createElement('script');
					document.getElementById('target').append(script);

					script.append(document.createComment("log('comment')"));
					script.append('');
					const element = document.createElement('b');
					element.textContent = "log('text of an element')";
					script.append(element);
					log('not started');

					script.append("log('text')");
					script.append("log('more text')");
					log('end');
				</script>
			`),
			expected: ['not started', 'text', 'end'],
		},
		{
			id: 'empty-text-node-changed-in-script',
			title: 'Changing the data of an empty text node in a script runs the script, whichever method changes it',
			spec: `${DOM}#concept-cd-replace`,
			html: page(`
				<div id="target"></div>
				<script>
					const emptyTextInScript = () => {
						const script = document.createElement('script');
						script.append(document.createTextNode(''));
						document.getElementById('target').append(script);
						return script.firstChild;
					};

					emptyTextInScript().nodeValue = "log('nodeValue')";
					emptyTextInScript().appendData("log('appendData')");
					emptyTextInScript().insertData(0, "log('insertData')");
					emptyTextInScript().replaceData(0, 0, "log('replaceData')");
					log('end');
				</script>
			`),
			expected: ['nodeValue', 'appendData', 'insertData', 'replaceData', 'end'],
			native: { chromium: ['end'] },
		},
		{
			id: 'splittext-in-activated-data-block',
			title: 'splitText runs a script in the page that was a data block until its type changed',
			spec: `${DOM}#dom-text-splittext`,
			html: page(`
				<script type="text/plain" id="block">log('script')</script>
				<script>
					const block = document.getElementById('block');
					block.type = 'text/javascript';
					log('type changed');

					block.firstChild.splitText(3);
					log('split');
				</script>
			`),
			expected: ['type changed', 'script', 'split'],
		},
		{
			id: 'normalize-in-activated-data-block',
			title: 'normalize runs a script in the page that was a data block until its type changed',
			spec: `${DOM}#dom-node-normalize`,
			html: page(`
				<script type="text/plain" id="block"></script>
				<script>
					const block = document.getElementById('block');
					block.append("log('scr", "ipt')");
					block.type = 'text/javascript';
					log('type changed');

					block.normalize();
					log('normalized', block.childNodes.length);
				</script>
			`),
			expected: ['type changed', 'script', 'normalized 1'],
			native: { chromium: ['type changed', 'normalized 1'], webkit: ['type changed', 'normalized 1'] },
		},
		{
			id: 'textcontent-of-activated-data-block',
			title: 'New textContent runs a script in the page that was a data block until its type changed',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<script type="text/plain" id="block">log('old text')</script>
				<script>
					const block = document.getElementById('block');
					block.type = 'text/javascript';
					log('type changed');

					block.textContent = "log('new text')";
					log('text changed');
				</script>
			`),
			expected: ['type changed', 'new text', 'text changed'],
		},
		{
			id: 'activated-data-block-replaced-by-clone',
			title: 'A clone of a data block with a JavaScript type runs when it replaces the original',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<script type="text/plain" id="block">log('script')</script>
				<script>
					const block = document.getElementById('block');
					const clone = block.cloneNode(true);
					clone.type = 'text/javascript';
					log('cloned');

					block.replaceWith(clone);
					log('replaced');
				</script>
			`),
			expected: ['cloned', 'script', 'replaced'],
		},
		{
			id: 'activated-data-block-parent-moved',
			title: 'A data block that got a JavaScript type runs once when its parent is moved',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<div id="parent"><script type="text/plain">log('script')</script></div>
				<script>
					const parent = document.getElementById('parent');
					parent.firstChild.type = 'text/javascript';
					log('type changed');

					document.body.append(parent);
					log('moved');
					document.body.append(parent);
					log('moved again');
				</script>
			`),
			expected: ['type changed', 'script', 'moved', 'moved again'],
		},
		{
			id: 'src-attribute-added-to-empty-script',
			title: 'An empty script in the page is fetched and run when it gets a src, whichever method sets it',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<div id="target"></div>
				<script>
					const emptyScript = () => {
						const script = document.createElement('script');
						script.onload = () => log('load');
						document.getElementById('target').append(script);
						return script;
					};
					const srcAttribute = (value) => {
						const attribute = document.createAttribute('src');
						attribute.value = value;
						return attribute;
					};

					emptyScript().setAttribute('src', 'a.js');
					emptyScript().setAttributeNS(null, 'src', 'b.js');
					emptyScript().setAttributeNode(srcAttribute('c.js'));
					emptyScript().attributes.setNamedItem(srcAttribute('d.js'));
					log('end');
				</script>
			`),
			files: {
				'a.js': `log('setAttribute')`,
				'b.js': { body: `log('setAttributeNS')`, delay: 150 },
				'c.js': { body: `log('setAttributeNode')`, delay: 300 },
				'd.js': { body: `log('setNamedItem')`, delay: 450 },
			},
			expected: [
				'end',
				'setAttribute',
				'load',
				'setAttributeNS',
				'load',
				'setAttributeNode',
				'load',
				'setNamedItem',
				'load',
			],
		},
		{
			id: 'src-attribute-node-of-activated-data-block',
			title: 'A new value of the src Attr node loads and runs a data block that got a JavaScript type',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<script type="text/plain" src="old.js" id="block"></script>
				<script>
					const block = document.getElementById('block');
					block.type = 'text/javascript';
					block.getAttributeNode('src').value = 'new.js';
					log('src changed');
				</script>
			`),
			files: { 'old.js': `log('old')`, 'new.js': `log('new')` },
			expected: ['src changed', 'new'],
			native: { firefox: ['src changed'] },
		},
		{
			id: 'toggleattribute-src-on-empty-script',
			title: 'An empty src from toggleAttribute fires an error event and uses the script up, so a later src is ignored',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const script = document.createElement('script');
					script.onerror = () => {
						log('error');
						script.src = 'a.js';
					};
					document.getElementById('target').append(script);

					script.toggleAttribute('src');
					log('toggled');
				</script>
			`),
			files: { 'a.js': `log('a')` },
			expected: ['toggled', 'error'],
			native: { chromium: ['toggled'] },
		},
		{
			id: 'script-inside-data-block-script',
			title: 'A script that is inserted into a data block runs, although the data block does not',
			spec: `${HTML}scripting.html#script-processing-model`,
			html: page(`
				<script type="text/plain" id="block">log('data block')</script>
				<script>
					${CREATE_SCRIPT}
					document.getElementById('block').append(createScript("log('inner')"));
					log('inserted');
				</script>
			`),
			expected: ['inner', 'inserted'],
		},
		{
			id: 'script-inside-detached-script',
			title: 'A script with a script in it runs before the inner one when both are inserted together',
			spec: `${DOM}#concept-shadow-including-tree-order`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const outer = createScript("log('outer', document.currentScript === outer)");
					const inner = createScript("log('inner', document.currentScript === inner)");
					outer.append(inner);
					log('detached');
					document.getElementById('target').append(outer);
				</script>
			`),
			expected: ['detached', 'outer true', 'inner true'],
			native: { firefox: ['detached', 'inner true', 'outer true'] },
		},

		// moveBefore
		{
			id: 'movebefore-executed-script',
			title: 'moveBefore does not run a script again',
			spec: `${DOM}#dom-parentnode-movebefore`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const script = createScript("log('script')");
					document.body.append(script);

					const target = document.getElementById('target');
					target.moveBefore(script, null);
					log('moved', script.parentNode === target);
				</script>
			`),
			expected: ['script', 'moved true'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'movebefore-detached-script',
			title: 'moveBefore throws for a script that is not in the page yet, and does not run it',
			spec: `${DOM}#move`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					try {
						document.getElementById('target').moveBefore(createScript("log('script')"), null);
						log('moved');
					} catch (error) {
						log(error.name);
					}
				</script>
			`),
			expected: ['HierarchyRequestError'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'movebefore-activated-data-block',
			title: 'moveBefore does not run a data block that got a JavaScript type, but a later insertion does',
			spec: `${DOM}#move`,
			html: page(`
				<div id="target"></div>
				<script type="text/plain" id="block">log('script')</script>
				<script>
					const block = document.getElementById('block');
					block.type = 'text/javascript';

					document.getElementById('target').moveBefore(block, null);
					log('moved');
					document.body.append(block);
					log('inserted');
				</script>
			`),
			expected: ['moved', 'script', 'inserted'],
			native: { firefox: ['script', 'moved', 'inserted'], webkit: 'unsupported' },
		},
		{
			id: 'movebefore-text-into-script',
			title: 'moveBefore of text into an empty script does not run it, but inserting more text does',
			spec: `${DOM}#move`,
			html: page(`
				<div id="target">log('moved text');</div>
				<script>
					const script = document.createElement('script');
					document.body.append(script);

					script.moveBefore(document.getElementById('target').firstChild, null);
					log('moved');
					script.append("log('inserted text')");
					log('inserted');
				</script>
			`),
			expected: ['moved', 'moved text', 'inserted text', 'inserted'],
			native: { webkit: 'unsupported' },
		},

		// Methods that parse HTML
		{
			id: 'html-setters-make-inert-scripts',
			title: 'Scripts from outerHTML and insertAdjacentHTML never run, also when moved, cloned or changed later',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-insertadjacenthtml`,
			html: page(`
				<div id="target"><p></p></div>
				<script>
					const target = document.getElementById('target');
					target.firstChild.outerHTML = "<script>log('outerHTML')<\\/script>";
					target.insertAdjacentHTML('beforeend', "<script>log('insertAdjacentHTML')<\\/script>");
					target.insertAdjacentHTML('beforeend', '<script><\\/script>');
					log('parsed', target.children.length);

					for (const script of [...target.children]) {
						document.body.append(script);
						document.body.append(script.cloneNode(true));
						script.append("log('new text')");
					}
					log('moved, cloned and changed');
				</script>
			`),
			expected: ['parsed 3', 'moved, cloned and changed'],
		},
		{
			id: 'innerhtml-of-detached-element',
			title: 'Scripts from innerHTML of a detached element do not run when the element is inserted',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-innerhtml`,
			html: page(`
				<div id="target"></div>
				<script>
					const element = document.createElement('div');
					element.innerHTML = "<script>log('script')<\\/script>";
					document.getElementById('target').append(element);
					log('inserted', element.firstChild.isConnected);
				</script>
			`),
			expected: ['inserted true'],
		},
		{
			id: 'innerhtml-data-block-activated',
			title: 'A data block from innerHTML never runs, even if it gets a JavaScript type and is inserted again',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					target.innerHTML = '<script type="text/plain">log("script")<\\/script>';
					const block = target.firstChild;
					block.type = 'text/javascript';
					document.body.append(block);
					log('inserted', block.isConnected);
				</script>
			`),
			expected: ['inserted true'],
		},
		{
			id: 'sethtmlunsafe-without-runscripts',
			title: 'Scripts from setHTMLUnsafe never run by default, also in a declarative shadow root',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-sethtmlunsafe`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					target.setHTMLUnsafe(\`
						<script>log('light')<\\/script>
						<p>
							<template shadowrootmode="open"><script>log('shadow')<\\/script></template>
						</p>
					\`);
					log('parsed', !!target.querySelector('p').shadowRoot);

					document.body.append(target.querySelector('script'));
					document.body.append(target.querySelector('p').shadowRoot.querySelector('script'));
					log('inserted again');
				</script>
			`),
			expected: ['parsed true', 'inserted again'],
		},
		{
			id: 'sethtml-removes-scripts',
			title: 'setHTML removes scripts from the markup',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-sethtml`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					target.setHTML("<b>bold</b><script>log('script')<\\/script>");
					log(target.innerHTML);
				</script>
			`),
			expected: ['<b>bold</b>'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'html-unsafe-methods-with-runscripts',
			title: 'The HTMLUnsafe methods insert all nodes, then run inline scripts in order with runScripts: true',
			spec: `${HTML}dynamic-markup-insertion.html#html-parsing-methods`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const run = (node, method) => {
						node[method + 'HTMLUnsafe'](
							\`<script>log('\${method} 1', !!document.querySelector('.\${method}'))<\\/script>
							<script>log('\${method} 2')<\\/script>
							<p class="\${method}"></p>\`,
							{ runScripts: true },
						);
						log('after', method);
					};

					run(target, 'set');
					run(target, 'append');
					run(target, 'prepend');
					run(target.firstElementChild, 'before');
					run(target.firstElementChild, 'after');
					run(target.firstElementChild, 'replaceWith');
				</script>
			`),
			expected: ['set', 'append', 'prepend', 'before', 'after', 'replaceWith'].flatMap((method) => [
				`${method} 1 true`,
				`${method} 2`,
				`after ${method}`,
			]),
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'html-unsafe-runscripts-shadow-and-text',
			title: 'runScripts: true also works for a shadow root and next to a text node',
			spec: `${HTML}dynamic-markup-insertion.html#html-parsing-methods`,
			html: page(`
				<div id="host"></div>
				<div id="target">text</div>
				<script>
					const root = document.getElementById('host').attachShadow({ mode: 'open' });
					root.setHTMLUnsafe("<script>log('shadow root')<\\/script>", { runScripts: true });
					log('after shadow root');

					const text = document.getElementById('target').firstChild;
					text.beforeHTMLUnsafe("<script>log('text')<\\/script>", { runScripts: true });
					log('after text');
				</script>
			`),
			expected: ['shadow root', 'after shadow root', 'text', 'after text'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'html-unsafe-runscripts-external',
			title: 'External scripts from setHTMLUnsafe with runScripts: true are async',
			spec: `${HTML}dynamic-markup-insertion.html#html-parsing-methods`,
			html: page(`
				<div id="target"></div>
				<script>
					document.getElementById('target').setHTMLUnsafe(
						\`<script src="slow.js"><\\/script>
						<script src="fast.js"><\\/script>
						<script>log('inline')<\\/script>\`,
						{ runScripts: true },
					);
					log('after');
				</script>
			`),
			files: { 'slow.js': { body: `log('slow')`, delay: 400 }, 'fast.js': `log('fast')` },
			expected: ['inline', 'after', 'fast', 'slow'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'html-unsafe-runscripts-detached',
			title: 'Scripts that setHTMLUnsafe with runScripts: true puts in a detached element run once it is inserted',
			spec: `${HTML}dynamic-markup-insertion.html#html-parsing-methods`,
			html: page(`
				<div id="target"></div>
				<script>
					const element = document.createElement('div');
					element.setHTMLUnsafe("<script>log('script')<\\/script>", { runScripts: true });
					log('detached');
					document.getElementById('target').append(element);
					log('inserted');
				</script>
			`),
			expected: ['detached', 'script', 'inserted'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'stream-html-unsafe-with-runscripts',
			title: 'streamAppendHTMLUnsafe with runScripts: true runs scripts in order, and waits for external ones',
			spec: `${HTML}dynamic-markup-insertion.html#html-streaming-methods`,
			html: page(`
				<div id="target"></div>
				<script type="module">
					const target = document.getElementById('target');
					const writer = target.streamAppendHTMLUnsafe({ runScripts: true }).getWriter();
					writer.write('<script src="slow.js"><\\/script>');
					writer.write("<script>log('inline', !!document.getElementById('late'))<\\/script>");
					writer.write('<p id="late"></p>');
					await writer.close();
					log('closed');
				</script>
			`),
			files: { 'slow.js': { body: `log('slow')`, delay: 200 } },
			expected: ['slow', 'inline false', 'closed'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'stream-html-unsafe-methods',
			title: 'Every HTML streaming method runs scripts with runScripts: true',
			spec: `${HTML}dynamic-markup-insertion.html#html-streaming-methods`,
			html: page(`
				<div id="target"></div>
				<script type="module">
					const target = document.getElementById('target');
					for (const method of ['', 'Append', 'Prepend', 'Before', 'After', 'ReplaceWith']) {
						const writer = target[\`stream\${method}HTMLUnsafe\`]({ runScripts: true }).getWriter();
						await writer.write(\`<script>log('stream\${method}')<\\/script>\`);
						await writer.close();
					}
					log('end');
				</script>
			`),
			expected: ['stream', 'streamAppend', 'streamPrepend', 'streamBefore', 'streamAfter', 'streamReplaceWith', 'end'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'stream-html-unsafe-without-runscripts',
			title: 'Scripts from streamAppendHTMLUnsafe never run by default',
			spec: `${HTML}dynamic-markup-insertion.html#html-streaming-methods`,
			html: page(`
				<div id="target"></div>
				<script type="module">
					const target = document.getElementById('target');
					const writer = target.streamAppendHTMLUnsafe().getWriter();
					await writer.write("<script>log('script')<\\/script>");
					await writer.close();
					log('closed', target.children.length);

					document.body.append(target.querySelector('script'));
					log('inserted again');
				</script>
			`),
			expected: ['closed 1', 'inserted again'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'template-for-parsed',
			title: 'The parser puts the content of <template for> at the marker with that name, and runs its scripts there',
			spec: `${HTML}scripting.html#attr-template-for`,
			html: page(`
				<div id="place"><?marker name="content"?></div>
				<script>log('before')</script>
				<template for="content">
					<script>log('patch', document.currentScript.parentNode.id)</script>
				</template>
				<script>log('after')</script>
			`),
			expected: ['before', 'patch place', 'after'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'template-for-inserted',
			title: 'A script in <template for> runs with runScripts: true, but not from innerHTML',
			spec: `${HTML}scripting.html#attr-template-for`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const html = \`<div><?marker name="content"?></div>
						<template for="content"><script>log('patch')<\\/script></template>\`;

					target.innerHTML = html;
					log('innerHTML', !!target.querySelector('div > script'));
					target.setHTMLUnsafe(html, { runScripts: true });
					log('setHTMLUnsafe', !!target.querySelector('div > script'));
				</script>
			`),
			expected: ['innerHTML true', 'patch', 'setHTMLUnsafe true'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'execcommand-inserthtml',
			title: "document.execCommand('insertHTML') inserts markup, but does not run its scripts",
			spec: 'https://w3c.github.io/editing/docs/execCommand/#the-inserthtml-command',
			html: page(`
				<div id="editor" contenteditable>text</div>
				<script>
					const editor = document.getElementById('editor');
					editor.focus();
					document.getSelection().selectAllChildren(editor);

					const html = "<b>bold</b><script>log('script')<\\/script>";
					log(document.execCommand('insertHTML', false, html));
					log(editor.querySelector('b')?.textContent);
				</script>
			`),
			expected: ['true', 'bold'],
		},

		// Templates and shadow trees
		{
			id: 'template-content-created-scripts',
			title: 'Scripts put in template.content do not run there, but their clones run on insertion',
			spec: `${HTML}scripting.html#template-contents`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const template = document.createElement('template');
					template.content.append(createScript("log('script')"));
					target.append(template);
					log('template inserted');

					target.append(template.content.cloneNode(true));
					log('first clone inserted');
					target.append(template.content.cloneNode(true));
					log('second clone inserted');
				</script>
			`),
			expected: ['template inserted', 'script', 'first clone inserted', 'script', 'second clone inserted'],
		},
		{
			id: 'template-innerhtml-scripts',
			title: 'Scripts from template.innerHTML never run, also when the content is cloned into the page',
			spec: `${HTML}scripting.html#template-contents`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const template = document.createElement('template');
					template.innerHTML = "<script>log('script')<\\/script>";
					target.append(template.content.cloneNode(true));
					log('clone inserted', target.children.length);
					target.append(template.content);
					log('content inserted', target.children.length);
				</script>
			`),
			expected: ['clone inserted 1', 'content inserted 2'],
		},
		{
			id: 'template-child-script',
			title: 'A script that is appended to a template element itself, not to its content, runs',
			spec: `${HTML}scripting.html#template-contents`,
			html: page(`
				<template id="template"></template>
				<script>
					${CREATE_SCRIPT}
					document.getElementById('template').append(createScript("log('script')"));
					log('inserted');
				</script>
			`),
			expected: ['script', 'inserted'],
		},
		{
			id: 'template-parsed-content-moved',
			title: 'A script in a <template> of the page runs when the content itself is moved into the page',
			spec: `${HTML}scripting.html#the-template-element`,
			html: page(`
				<template id="template"><p><script>log('script')</script></p></template>
				<script>
					const { content } = document.getElementById('template');
					log('parsed', content.childNodes.length);
					document.body.append(content);
					log('moved', content.childNodes.length);
				</script>
			`),
			expected: ['parsed 1', 'script', 'moved 0'],
		},
		{
			id: 'shadow-tree-descendant-insertion',
			title: 'A script runs when it is inserted deep in a shadow tree, or into a slot as fallback content',
			spec: `${DOM}#dom-element-attachshadow`,
			html: page(`
				<div id="host"></div>
				<script>
					${CREATE_SCRIPT}
					const root = document.getElementById('host').attachShadow({ mode: 'open' });
					root.innerHTML = '<p></p><slot></slot>';

					root.querySelector('p').append(createScript("log('in an element')"));
					root.querySelector('slot').append(createScript("log('in a slot')"));
					log('end');
				</script>
			`),
			expected: ['in an element', 'in a slot', 'end'],
		},
		{
			id: 'shadow-host-inserted',
			title: 'Scripts in the closed shadow tree of a detached host run when the host is inserted',
			spec: `${DOM}#concept-shadow-including-tree-order`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const host = document.createElement('div');
					host.append(createScript("log('light child')"));
					host.attachShadow({ mode: 'closed' }).append(createScript("log('shadow child')"));
					log('detached');

					document.getElementById('target').append(host);
					log('inserted');
				</script>
			`),
			expected: ['detached', 'shadow child', 'light child', 'inserted'],
		},
		{
			id: 'shadow-host-cloned',
			title: 'Scripts in the copied shadow tree of a cloned host run when the clone is inserted',
			spec: `${DOM}#concept-node-clone`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const host = document.createElement('div');
					const root = host.attachShadow({ mode: 'open', clonable: true });
					root.append(createScript("log('script')"));

					const clone = host.cloneNode(true);
					log('cloned', !!clone.shadowRoot);
					document.getElementById('target').append(clone);
					log('inserted');
				</script>
			`),
			expected: ['cloned true', 'script', 'inserted'],
		},
		{
			id: 'declarative-shadow-nested-and-external',
			title: 'Inline and external scripts in nested declarative shadow roots run in document order',
			spec: `${HTML}scripting.html#attr-template-shadowrootmode`,
			html: page(`
				<div id="outer">
					<template shadowrootmode="open">
						<script src="external.js"></script>
						<div>
							<template shadowrootmode="open">
								<script>log('nested', document.currentScript)</script>
							</template>
						</div>
					</template>
				</div>
				<script>log('after', !!document.getElementById('outer').shadowRoot)</script>
			`),
			files: { 'external.js': { body: `log('external', document.currentScript)`, delay: 150 } },
			expected: ['external null', 'nested null', 'after true'],
		},
		{
			id: 'slotted-script',
			title: 'A script child of a shadow host runs once on insertion, and slotting does not run it again',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="host"></div>
				<script>
					${CREATE_SCRIPT}
					const host = document.getElementById('host');
					const root = host.attachShadow({ mode: 'open' });
					root.innerHTML = '<slot name="a"></slot><slot name="b"></slot>';

					const script = createScript("log('script')");
					script.slot = 'a';
					host.append(script);
					log('inserted', script.assignedSlot.name);
					script.slot = 'b';
					log('slot changed', script.assignedSlot.name);
				</script>
			`),
			expected: ['script', 'inserted a', 'slot changed b'],
		},
		{
			id: 'manually-slotted-script',
			title: 'A script that is slotted with slot.assign() runs once, when it is inserted',
			spec: `${HTML}scripting.html#dom-slot-assign`,
			html: page(`
				<div id="host"></div>
				<script>
					${CREATE_SCRIPT}
					const host = document.getElementById('host');
					const slot = document.createElement('slot');
					host.attachShadow({ mode: 'open', slotAssignment: 'manual' }).append(slot);

					const script = createScript("log('script')");
					slot.assign(script);
					log('assigned');
					host.append(script);
					log('inserted', script.assignedSlot === slot);
					slot.assign();
					slot.assign(script);
					log('assigned again');
				</script>
			`),
			expected: ['assigned', 'script', 'inserted true', 'assigned again'],
		},

		// SVG, MathML and custom elements
		{
			id: 'html-script-in-inserted-svg',
			title: 'An HTML script in the foreignObject of an svg runs when the svg is inserted',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const SVG = 'http://www.w3.org/2000/svg';
					const target = document.getElementById('target');
					const svgWithScript = (name) => {
						const foreignObject = document.createElementNS(SVG, 'foreignObject');
						foreignObject.append(createScript("log('" + name + "')"));
						const svg = document.createElementNS(SVG, 'svg');
						svg.append(foreignObject);
						return svg;
					};

					target.appendChild(svgWithScript('appendChild'));
					target.insertBefore(svgWithScript('insertBefore'), target.firstChild);
					target.append(svgWithScript('append'));
					log('end');
				</script>
			`),
			expected: ['appendChild', 'insertBefore', 'append', 'end'],
		},
		{
			id: 'html-script-in-inserted-mathml',
			title: 'An HTML script in a MathML element runs when the math element is inserted',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const MATHML = 'http://www.w3.org/1998/Math/MathML';
					const text = document.createElementNS(MATHML, 'mtext');
					text.append(createScript("log('script')"));
					const math = document.createElementNS(MATHML, 'math');
					math.append(text);

					document.getElementById('target').append(math);
					log('inserted');
				</script>
			`),
			expected: ['script', 'inserted'],
		},
		{
			id: 'svg-script-inserted-inline',
			title: 'An inline SVG script runs synchronously on insertion, directly or in an svg element',
			spec: 'https://www.w3.org/TR/SVG2/interact.html#ScriptElement',
			html: page(`
				<div id="target"></div>
				<script>
					const SVG = 'http://www.w3.org/2000/svg';
					const target = document.getElementById('target');
					const svgScript = (code) => {
						const script = document.createElementNS(SVG, 'script');
						script.textContent = code;
						return script;
					};

					target.append(svgScript("log('direct')"));
					log('after direct');

					const svg = document.createElementNS(SVG, 'svg');
					svg.append(svgScript("log('in svg')"));
					target.append(svg);
					log('after svg');

					svg.append(svgScript("log('into svg in the page')"));
					log('end');
				</script>
			`),
			expected: ['direct', 'after direct', 'in svg', 'after svg', 'into svg in the page', 'end'],
		},
		{
			id: 'svg-script-inserted-external',
			title: 'An inserted SVG script loads its code from href, and fires load after it ran',
			spec: 'https://www.w3.org/TR/SVG2/interact.html#ScriptElement',
			html: page(`
				<svg id="svg"></svg>
				<script>
					const script = document.createElementNS('http://www.w3.org/2000/svg', 'script');
					script.setAttribute('href', 'a.js');
					script.addEventListener('load', () => log('load'));
					document.getElementById('svg').append(script);
					log('inserted');
				</script>
			`),
			files: { 'a.js': `log('a')` },
			expected: ['inserted', 'a', 'load'],
		},
		{
			id: 'custom-element-callback-inserts-scripts',
			title: 'Scripts that connectedCallback inserts in the element or its shadow root run inside the callback',
			spec: `${HTML}custom-elements.html#custom-element-reactions`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					customElements.define(
						'inserts-scripts',
						class extends HTMLElement {
							connectedCallback() {
								this.append(createScript("log('light')"));
								log('after light');
								this.attachShadow({ mode: 'open' }).append(createScript("log('shadow')"));
								log('after shadow');
							}
						},
					);
					document.getElementById('target').append(document.createElement('inserts-scripts'));
					log('inserted');
				</script>
			`),
			expected: ['light', 'after light', 'shadow', 'after shadow', 'inserted'],
		},
		{
			id: 'custom-element-shadow-root-methods',
			title:
				'Scripts that a custom element inserts with append(), prepend() and replaceChildren() of its shadow root run in the page',
			spec: `${DOM}#interface-parentnode`,
			html: page(`
				<div id="target"></div>
				<script>
					var pageGlobal = 1;
					${CREATE_SCRIPT}
					customElements.define(
						'shadow-root-methods',
						class extends HTMLElement {
							constructor() {
								super();
								this.attachShadow({ mode: 'open' });
							}
							run() {
								for (const method of ['append', 'prepend', 'replaceChildren']) {
									this.shadowRoot[method](createScript("log('" + method + "', typeof pageGlobal)"), 'text');
									log('after', method, this.shadowRoot.childNodes.length);
								}
							}
						},
					);
					const element = document.createElement('shadow-root-methods');
					document.getElementById('target').append(element);
					element.run();
				</script>
			`),
			expected: [
				'append number',
				'after append 2',
				'prepend number',
				'after prepend 4',
				'replaceChildren number',
				'after replaceChildren 2',
			],
		},
		{
			id: 'custom-element-callback-after-script',
			title: 'A script runs before the connectedCallback of a custom element that is inserted in the same call',
			spec: `${HTML}custom-elements.html#custom-element-reactions`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					customElements.define(
						'logs-connected',
						class extends HTMLElement {
							connectedCallback() {
								log('connectedCallback');
							}
						},
					);
					document
						.getElementById('target')
						.append(document.createElement('logs-connected'), createScript("log('script')"));
					log('inserted');
				</script>
			`),
			expected: ['script', 'connectedCallback', 'inserted'],
		},
		{
			id: 'custom-element-upgrade-inserts-script',
			title: 'define() upgrades elements from innerHTML and from the page, and scripts that they insert run',
			spec: `${HTML}custom-elements.html#upgrades`,
			html: page(`
				<upgraded-element id="parsed"></upgraded-element>
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					document.getElementById('target').innerHTML = '<upgraded-element id="innerHTML"></upgraded-element>';
					customElements.define(
						'upgraded-element',
						class extends HTMLElement {
							connectedCallback() {
								this.append(createScript("log('script', document.currentScript.parentNode.id)"));
							}
						},
					);
					log('defined');
				</script>
			`),
			expected: ['script parsed', 'script innerHTML', 'defined'],
		},
		{
			id: 'customized-builtin-script',
			title: 'A customized built-in script runs, and then its connectedCallback is called',
			spec: `${HTML}custom-elements.html#customized-built-in-element`,
			html: page(`
				<div id="target"></div>
				<script>
					customElements.define(
						'custom-script',
						class extends HTMLScriptElement {
							connectedCallback() {
								log('connectedCallback', this === script);
							}
						},
						{ extends: 'script' },
					);
					const script = document.createElement('script', { is: 'custom-script' });
					script.textContent = "log('script', document.currentScript === script)";
					document.getElementById('target').append(script);
					log('inserted');
				</script>
			`),
			expected: ['script true', 'connectedCallback true', 'inserted'],
			native: { webkit: ['script true', 'inserted'] },
		},

		// Scripts from other documents
		{
			id: 'script-created-by-xml-documents',
			title: 'Scripts created by an XML document or an XHR response document run when inserted into the page',
			spec: `${DOM}#dom-domimplementation-createdocument`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const insertScriptOf = (otherDocument, code) => {
						const script = otherDocument.createElementNS('http://www.w3.org/1999/xhtml', 'script');
						script.textContent = code;
						target.append(script);
					};

					insertScriptOf(document.implementation.createDocument(null, 'root'), "log('createDocument')");
					log('inserted');

					const xhr = new XMLHttpRequest();
					xhr.open('GET', 'data.xml');
					xhr.onload = () => {
						insertScriptOf(xhr.responseXML, "log('responseXML')");
						log('inserted');
					};
					xhr.send();
				</script>
			`),
			files: { 'data.xml': '<root/>' },
			expected: ['createDocument', 'inserted', 'responseXML', 'inserted'],
		},
		{
			id: 'scripts-parsed-in-inert-documents',
			title: 'Scripts parsed by parseHTMLUnsafe, or in an XHR response document, never run in the page',
			spec: `${HTML}dynamic-markup-insertion.html#dom-parsehtmlunsafe`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const insertScriptsOf = (otherDocument) => {
						const script = otherDocument.querySelector('script');
						target.append(document.importNode(script, true), script);
						log('inserted', target.children.length);
					};

					insertScriptsOf(Document.parseHTMLUnsafe("<script>log('parseHTMLUnsafe')<\\/script>"));

					const xhr = new XMLHttpRequest();
					xhr.open('GET', 'data.html');
					xhr.responseType = 'document';
					xhr.onload = () => insertScriptsOf(xhr.response);
					xhr.send();
				</script>
			`),
			files: { 'data.html': `<!doctype html><script>log('XHR')</script>` },
			expected: ['inserted 2', 'inserted 4'],
		},
		{
			id: 'script-connected-in-inert-document',
			title:
				'A script that was inserted into a document without scripting never runs, but a new one with its text does',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('script')");
					document.implementation.createHTMLDocument('').body.append(script);

					target.append(script);
					log('inserted');
					target.append(createScript(script.textContent));
					log('new one inserted');
				</script>
			`),
			expected: ['inserted', 'script', 'new one inserted'],
		},
		{
			id: 'domparser-data-block-activated',
			title: 'A data block from DOMParser runs when it gets a JavaScript type and is inserted into the page',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const html = '<script type="text/plain">log("script")<\\/script>';
					const script = new DOMParser().parseFromString(html, 'text/html').querySelector('script');
					script.type = 'text/javascript';
					document.getElementById('target').append(script);
					log('inserted');
				</script>
			`),
			expected: ['script', 'inserted'],
			// marks all scripts from DOMParser as already started
			native: { firefox: ['inserted'] },
		},
		{
			id: 'xslt-transform-to-fragment',
			title: 'A script that transformToFragment creates runs when the result is inserted',
			spec: `${HTML}scripting.html#scriptTagXSLT`,
			html: page(`
				<div id="target"></div>
				<script>
					const stylesheet = \`
						<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
							<xsl:output method="html" />
							<xsl:template match="/"><script>log('script')<\\/script></xsl:template>
						</xsl:stylesheet>\`;
					const parseXml = (xml) => new DOMParser().parseFromString(xml.trim(), 'text/xml');
					const processor = new XSLTProcessor();
					processor.importStylesheet(parseXml(stylesheet));

					const fragment = processor.transformToFragment(parseXml('<root/>'), document);
					log('transformed');
					document.getElementById('target').append(fragment);
					log('inserted');
				</script>
			`),
			expected: ['transformed', 'script', 'inserted'],
			native: { chromium: 'unsupported' },
		},
		{
			id: 'xslt-transform-to-document',
			title: 'A script that transformToDocument creates does not run',
			spec: `${HTML}scripting.html#scriptTagXSLT`,
			html: page(`
				<script>
					const stylesheet = \`
						<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
							<xsl:output method="html" />
							<xsl:template match="/">
								<html><body><script>log('script')<\\/script></body></html>
							</xsl:template>
						</xsl:stylesheet>\`;
					const parseXml = (xml) => new DOMParser().parseFromString(xml.trim(), 'text/xml');
					const processor = new XSLTProcessor();
					processor.importStylesheet(parseXml(stylesheet));

					const result = processor.transformToDocument(parseXml('<root/>'));
					log('transformed', !!result.querySelector('script'));
				</script>
			`),
			expected: ['transformed true'],
			native: { chromium: 'unsupported' },
		},
		{
			id: 'script-from-nested-iframe-document',
			title: 'A script that was created by the document of an iframe runs in the page that it is inserted into',
			spec: `${HTML}scripting.html#preparation-time-document`,
			html: page(`
				<iframe id="iframe"></iframe>
				<script>
					const { contentDocument } = document.getElementById('iframe');
					const script = contentDocument.createElement('script');
					script.textContent = "log('script')";
					document.body.append(script);
					log('inserted');
				</script>
			`),
			expected: ['script', 'inserted'],
		},
		{
			id: 'script-inserted-into-nested-iframe',
			title: 'A script that the page inserts into an iframe runs in the iframe, and not again when it is moved back',
			spec: `${HTML}scripting.html#preparation-time-document`,
			html: page(`
				<iframe id="iframe"></iframe>
				<script>
					${CREATE_SCRIPT}
					const { contentDocument } = document.getElementById('iframe');
					const script = createScript("log('script')");
					contentDocument.body.append(script);
					log('inserted');
					document.body.append(script);
					log('moved back');
				</script>
			`),
			expected: ['child:script', 'inserted', 'moved back'],
		},
		{
			id: 'external-script-moved-to-inert-document',
			title: 'An external script does not run, or fire events, if it moves to an inert document while it loads',
			spec: `${HTML}scripting.html#execute-the-script-element`,
			html: page(`
				<div id="target"></div>
				<script>
					const target = document.getElementById('target');
					const append = (src) => {
						const script = document.createElement('script');
						script.src = src;
						script.onload = () => log('load', src);
						script.onerror = () => log('error', src);
						target.append(script);
						return script;
					};

					const moved = append('moved.js');
					append('later.js');
					document.implementation.createHTMLDocument('').body.append(moved);
					log('moved');
				</script>
			`),
			files: {
				'moved.js': { body: `log('moved.js')`, delay: 100 },
				'later.js': { body: `log('later.js')`, delay: 300 },
			},
			expected: ['moved', 'later.js', 'load later.js'],
			// fires error when the fetch completes
			native: { firefox: ['moved', 'error moved.js', 'later.js', 'load later.js'] },
			settle: 500,
		},

		// Borrowed and patched methods
		{
			id: 'borrowed-prototype-methods',
			title: 'Insertion methods called through their prototype run scripts like the methods of the node',
			spec: `${DOM}#dom-node-appendchild`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					Node.prototype.appendChild.call(target, createScript("log('appendChild')"));
					Element.prototype.append.call(target, createScript("log('append')"));
					Element.prototype.insertAdjacentElement.call(
						target,
						'beforeend',
						createScript("log('insertAdjacentElement')"),
					);
					log('end');
				</script>
			`),
			expected: ['appendChild', 'append', 'insertAdjacentElement', 'end'],
		},
		{
			id: 'borrowed-methods-of-iframe',
			title: 'Insertion methods taken from the window of an iframe run scripts in the page that owns the target',
			spec: `${DOM}#concept-node-insert`,
			html: page(`
				<iframe id="iframe"></iframe>
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const { Node, Element } = document.getElementById('iframe').contentWindow;
					Node.prototype.appendChild.call(target, createScript("log('appendChild')"));
					Element.prototype.append.call(target, createScript("log('append')"));
					log('end');
				</script>
			`),
			expected: ['appendChild', 'append', 'end'],
		},
		{
			id: 'insertion-of-observed-node',
			title: 'A script runs in an element that the page first got from a MutationObserver record',
			spec: `${DOM}#interface-mutationobserver`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const observer = new MutationObserver((records) => {
						observer.disconnect();
						const [element] = records[0].addedNodes;
						element.remove();
						element.append(createScript("log('script')"));
						log('detached');
						target.append(element);
						log('inserted');
					});
					observer.observe(target, { childList: true });
					target.innerHTML = '<div></div>';
				</script>
			`),
			expected: ['detached', 'script', 'inserted'],
		},
		{
			id: 'mutation-record-taken-by-inserted-script',
			title: 'An inserted script can already take the mutation record of its own insertion',
			spec: `${DOM}#queue-a-tree-mutation-record`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const parent = document.createElement('section');
					parent.append(
						createScript(\`
							const records = observer.takeRecords();
							log('records', records.length, records[0]?.addedNodes[0] === parent);
						\`),
					);

					const observer = new MutationObserver(() => log('callback'));
					observer.observe(target, { childList: true, subtree: true });
					target.append(parent);
					log('inserted');
				</script>
			`),
			expected: ['records 1 true', 'inserted'],
		},
		{
			id: 'mutation-records-of-script-insertion',
			title: 'Inserting a script queues one mutation record, with the script as the only added node',
			spec: `${DOM}#queue-a-tree-mutation-record`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const target = document.getElementById('target');
					const script = createScript("log('script')");
					const parent = document.createElement('section');
					parent.append(createScript("log('nested script')"));

					new MutationObserver((records) => {
						for (const { addedNodes, removedNodes } of records) {
							log(addedNodes.length, 'added', removedNodes.length, 'removed');
							log(addedNodes[0] === script, addedNodes[0] === parent);
						}
					}).observe(target, { childList: true, subtree: true });
					target.append(script);
					target.append(parent);
				</script>
			`),
			expected: ['script', 'nested script', '1 added 0 removed', 'true false', '1 added 0 removed', 'false true'],
		},
		{
			id: 'mutation-records-inside-inserted-element',
			title: 'Inserting an element that contains a script queues no mutation record for the content of the element',
			spec: `${DOM}#queue-a-tree-mutation-record`,
			html: page(`
				<div id="target"></div>
				<script>
					${CREATE_SCRIPT}
					const parent = document.createElement('section');
					const script = createScript("log('script')");
					parent.append(script);

					const observer = new MutationObserver(() => {});
					observer.observe(parent, { attributes: true, childList: true, subtree: true });
					document.getElementById('target').append(parent);
					log('records', observer.takeRecords().length);
					log('same script', parent.firstChild === script, script.attributes.length);
				</script>
			`),
			expected: ['script', 'records 0', 'same script true 0'],
		},
		{
			id: 'observer-removes-parsed-classic-script',
			title: 'A MutationObserver can remove an inline script while the page is parsed, before it runs',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: page(`
				<script>
					new MutationObserver(() => {
						if (document.getElementById('blocked')) log('removed');
						document.getElementById('blocked')?.remove();
					}).observe(document, { childList: true, subtree: true });
				</script>
				<script id="blocked">log('blocked')</script>
				<script>log('end')</script>
			`),
			expected: ['removed', 'end'],
		},
		{
			id: 'observer-removes-parsed-module',
			title: 'A MutationObserver can remove an inline module while the page is parsed, before it runs',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: page(`
				<script>
					new MutationObserver(() => {
						if (document.getElementById('blocked')) log('removed');
						document.getElementById('blocked')?.remove();
					}).observe(document, { childList: true, subtree: true });
				</script>
				<script type="module" id="blocked">log('blocked')</script>
				<script type="module">log('end')</script>
			`),
			expected: ['removed', 'end'],
		},
		{
			id: 'observer-disables-parsed-script',
			title: 'A MutationObserver can turn an external script into a data block before the parser starts it',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: page(`
				<script>
					new MutationObserver(() => {
						const blocked = document.getElementById('blocked');
						if (blocked && blocked.type !== 'text/plain') {
							blocked.type = 'text/plain';
							log('disabled');
						}
					}).observe(document, { childList: true, subtree: true });
				</script>
				<script src="blocked.js" id="blocked"></script>
				<script>log('end')</script>
			`),
			files: { 'blocked.js': `log('blocked')` },
			expected: ['disabled', 'end'],
		},
		{
			id: 'page-overrides-createelement',
			title: 'A page can replace document.createElement to intercept how scripts are created',
			spec: `${DOM}#dom-document-createelement`,
			html: page(`
				<script>
					'use strict';
					const original = document.createElement;
					document.createElement = function (name) {
						log('createElement', name);
						return original.apply(document, arguments);
					};
				</script>
				<script>
					const script = document.createElement('script');
					script.textContent = "log('script')";
					document.body.append(script);
				</script>
			`),
			expected: ['createElement script', 'script'],
		},
		{
			id: 'page-patches-dom-prototypes',
			title: 'A page can patch DOM prototypes to see how scripts are created and inserted',
			spec: `${DOM}#dom-node-appendchild`,
			html: page(`
				<script>
					const { appendChild } = Node.prototype;
					Node.prototype.appendChild = function (node) {
						log('appendChild', node.localName);
						return appendChild.call(this, node);
					};
					const { setAttribute } = Element.prototype;
					Element.prototype.setAttribute = function (name, value) {
						log('setAttribute', name);
						return setAttribute.call(this, name, value);
					};
					const src = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
					Object.defineProperty(HTMLScriptElement.prototype, 'src', {
						...src,
						set(value) {
							log('src', value);
							src.set.call(this, value);
						},
					});
				</script>
				<script>
					const script = document.createElement('script');
					script.src = 'a.js';
					script.setAttribute('data-name', 'value');
					document.body.appendChild(script);
					log('end');
				</script>
			`),
			files: { 'a.js': `log('a')` },
			expected: ['src a.js', 'setAttribute data-name', 'appendChild script', 'end', 'a'],
		},
	],
	untested: [
		{
			id: 'host-document-as-source',
			title: 'A script moves between the DOM of the app shell and the DOM of the fragment',
			spec: `${HTML}scripting.html#prepare-the-script-element`,
			reason:
				'A page on its own has no app shell, so there is no native behavior to compare with. By analogy with documents, a script should run in the realm that owns the tree it is inserted into.',
			prediction: 'Works: a script runs in the realm of the page that inserts it.',
		},
	],
};
