// Words in links to specifications and in ids:
// cspell:ignore createcontextualfragment createdynamicfunction formaction hostgetimportmetaproperties
// cspell:ignore hostloadimportedmodule initialisation innerhtml insertadjacenthtml mathml mediaevents nameditem
// cspell:ignore outerhtml performeval setattribute sethtmlunsafe webappapis xlink
import type { CaseGroup } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';
const DOM = 'https://dom.spec.whatwg.org/';
const ECMA262 = 'https://tc39.es/ecma262/';
const CSP = 'https://w3c.github.io/webappsec-csp/';
const TRUSTED_TYPES = 'https://w3c.github.io/trusted-types/dist/spec/';

const policy = (csp: string) => ({
	headers: { 'content-security-policy': csp },
	fragmentRealmHeaders: { 'content-security-policy': csp },
});

export const handlersAndStrings: CaseGroup = {
	group: 'Event handler attributes',
	cases: [
		{
			id: 'handler-attr-parsed',
			title: 'An event handler attribute in the HTML runs in the global scope of the page',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<button id="b" onclick="log(event.type, this.id, typeof answer)">button</button>
						<script>
							var answer = 42;
							document.getElementById('b').click();
						</script>
					</body>
				</html>`,
			expected: ['click b number'],
		},
		{
			id: 'handler-attr-calls-page-function',
			title: 'An event handler attribute can call functions, and read let and const variables, of classic scripts',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="greet(greeting)">button</button>
						<script>
							const greeting = 'hello';
							function greet(text) {
								log(text);
							}
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['hello'],
		},
		{
			id: 'handler-attr-setattribute',
			title: 'A handler set with setAttribute() is active at once, also on an element that is not in the document',
			spec: `${HTML}webappapis.html#event-handler-content-attributes`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const button = document.createElement('button');
							button.setAttribute('onclick', 'log("detached", typeof answer)');
							button.click();
							document.body.append(button);
							button.setAttribute('onclick', 'log("connected", typeof answer)');
							button.click();
							log('end');
						</script>
					</body>
				</html>`,
			expected: ['detached number', 'connected number', 'end'],
		},
		{
			id: 'handler-attr-attribute-nodes',
			title: 'A handler attribute can be added as an Attr node or with a namespace',
			spec: `${DOM}#handle-attribute-changes`,
			html: `<!doctype html>
				<html>
					<body>
						<button>button</button>
						<script>
							var answer = 42;
							const button = document.querySelector('button');
							const onclick = (code) => {
								const attr = document.createAttribute('onclick');
								attr.value = code;
								return attr;
							};

							button.setAttributeNode(onclick('log("setAttributeNode", typeof answer)'));
							button.click();
							button.attributes.setNamedItem(onclick('log("setNamedItem", typeof answer)'));
							button.click();
							button.setAttributeNS(null, 'onclick', 'log("setAttributeNS", typeof answer)');
							button.click();
						</script>
					</body>
				</html>`,
			expected: ['setAttributeNode number', 'setNamedItem number', 'setAttributeNS number'],
		},
		{
			id: 'handler-attr-attribute-node-value',
			title: 'Changing the value of the Attr node changes the handler',
			spec: `${DOM}#handle-attribute-changes`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log('original', typeof answer)">button</button>
						<script>
							var answer = 42;
							const button = document.querySelector('button');
							const attr = button.getAttributeNode('onclick');
							for (const property of ['value', 'nodeValue', 'textContent']) {
								attr[property] = 'log("' + property + '", typeof answer)';
								button.click();
							}
						</script>
					</body>
				</html>`,
			expected: ['value number', 'nodeValue number', 'textContent number'],
		},
		{
			id: 'handler-attr-removed',
			title: 'Removing the attribute removes the handler',
			spec: `${HTML}webappapis.html#deactivate-an-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<button>button</button>
						<script>
							var answer = 42;
							const button = document.querySelector('button');
							const removals = {
								removeAttribute: () => button.removeAttribute('onclick'),
								toggleAttribute: () => button.toggleAttribute('onclick'),
								removeNamedItem: () => button.attributes.removeNamedItem('onclick'),
							};
							for (const [name, remove] of Object.entries(removals)) {
								button.setAttribute('onclick', 'log("before ' + name + '", typeof answer)');
								button.click();
								remove();
								button.click();
								log(button.onclick);
							}
						</script>
					</body>
				</html>`,
			expected: [
				'before removeAttribute number',
				'null',
				'before toggleAttribute number',
				'null',
				'before removeNamedItem number',
				'null',
			],
		},
		{
			id: 'handler-attr-innerhtml',
			title: 'Handler attributes in markup set with innerHTML are active at once, although scripts in it do not run',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-innerhtml`,
			html: `<!doctype html>
				<html>
					<body>
						<div></div>
						<script>
							var answer = 42;
							const div = document.querySelector('div');
							div.innerHTML = '<script>log("script")<\\/script><button onclick="log(typeof answer)">button</button>';
							div.querySelector('button').click();
							log('end');
						</script>
					</body>
				</html>`,
			expected: ['number', 'end'],
		},
		{
			id: 'handler-attr-innerhtml-image-error',
			title: 'An image inserted with innerHTML runs its onerror attribute when it fails to load',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-innerhtml`,
			html: `<!doctype html>
				<html>
					<body>
						<div></div>
						<script>
							var answer = 42;
							document.querySelector('div').innerHTML = '<img src="missing.png" onerror="log(event.type, typeof answer)">';
							log('end');
						</script>
					</body>
				</html>`,
			expected: ['end', 'error number'],
		},
		{
			id: 'handler-attr-outerhtml-insertadjacenthtml',
			title: 'Handler attributes in markup inserted with outerHTML and insertAdjacentHTML() are active at once',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-insertadjacenthtml`,
			html: `<!doctype html>
				<html>
					<body>
						<div></div>
						<script>
							var answer = 42;
							document.querySelector('div').outerHTML =
								'<button id="outer" onclick="log(this.id, typeof answer)">button</button>';
							const outer = document.getElementById('outer');
							outer.click();
							outer.insertAdjacentHTML(
								'afterend',
								'<button id="adjacent" onclick="log(this.id, typeof answer)">button</button>',
							);
							document.getElementById('adjacent').click();
						</script>
					</body>
				</html>`,
			expected: ['outer number', 'adjacent number'],
		},
		{
			id: 'handler-attr-sethtmlunsafe',
			title: 'Handler attributes in markup set with setHTMLUnsafe() are active at once',
			spec: `${HTML}dynamic-markup-insertion.html#dom-element-sethtmlunsafe`,
			html: `<!doctype html>
				<html>
					<body>
						<div></div>
						<script>
							var answer = 42;
							const div = document.querySelector('div');
							div.setHTMLUnsafe('<button onclick="log(typeof answer)">button</button>');
							div.firstChild.click();
						</script>
					</body>
				</html>`,
			expected: ['number'],
		},
		{
			id: 'handler-attr-contextual-fragment',
			title: 'Handler attributes in markup from createContextualFragment() are active, before and after insertion',
			spec: `${HTML}dynamic-markup-insertion.html#dom-range-createcontextualfragment`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const range = document.createRange();
							range.selectNodeContents(document.body);
							const fragment = range.createContextualFragment(
								'<button onclick="log(this.isConnected, typeof answer)">button</button>',
							);
							const button = fragment.firstChild;
							button.click();
							document.body.append(fragment);
							button.click();
						</script>
					</body>
				</html>`,
			expected: ['false number', 'true number'],
		},
		{
			id: 'handler-attr-clone',
			title: 'A clone gets the handler from the attribute, but not one that was set with the onclick property',
			spec: `${DOM}#concept-node-clone`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log('attribute', typeof answer)">button</button>
						<script>
							var answer = 42;
							const button = document.querySelector('button');
							button.onclick = () => log('property');
							button.click();
							button.cloneNode(true).click();
							document.importNode(button, true).click();
						</script>
					</body>
				</html>`,
			expected: ['property', 'attribute number', 'attribute number'],
		},
		{
			id: 'handler-attr-template-content',
			title: 'Handler attributes in a template are active in the copies of its content',
			spec: `${HTML}scripting.html#the-template-element`,
			html: `<!doctype html>
				<html>
					<body>
						<template><button onclick="log(typeof answer)">button</button></template>
						<script>
							var answer = 42;
							const { content } = document.querySelector('template');
							document.body.append(content.cloneNode(true));
							document.body.lastElementChild.click();
							document.body.append(document.importNode(content, true));
							document.body.lastElementChild.click();
						</script>
					</body>
				</html>`,
			expected: ['number', 'number'],
		},
		{
			id: 'handler-attr-from-inert-document',
			title: 'A handler attribute of an element from an inert document works once the element is in the page',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const markup = (label) => '<button onclick="log(\\'' + label + '\\', typeof answer)">button</button>';

							const parsed = new DOMParser().parseFromString(markup('DOMParser'), 'text/html');

							const created = document.implementation.createHTMLDocument();
							created.body.innerHTML = markup('createHTMLDocument');

							const template = document.createElement('template');
							template.innerHTML = markup('template');

							for (const inert of [parsed, created, template.content]) {
								const button = inert.querySelector('button');
								document.body.append(button);
								button.click();
							}
						</script>
					</body>
				</html>`,
			expected: ['DOMParser number', 'createHTMLDocument number', 'template number'],
		},
		{
			id: 'handler-attr-used-in-inert-document',
			title: 'In an inert document a handler attribute does nothing and reads as null, and still works after a move',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const inert = new DOMParser().parseFromString(
								'<button onclick="log(typeof answer)">button</button>',
								'text/html',
							);
							const button = inert.querySelector('button');
							log(button.onclick);
							button.click();
							document.body.append(button);
							button.click();
						</script>
					</body>
				</html>`,
			expected: ['null', 'number'],
			// Chromium drops the handler when it is used while the element is in the inert document
			native: { chromium: ['null'] },
		},
		{
			id: 'handler-attr-new-image',
			title: 'A handler attribute works on an image created with new Image()',
			spec: `${HTML}embedded-content.html#dom-image`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							for (const isConnected of [false, true]) {
								const image = new Image();
								image.setAttribute('onclick', 'log(this.isConnected, typeof answer)');
								if (isConnected) document.body.append(image);
								image.click();
							}
						</script>
					</body>
				</html>`,
			expected: ['false number', 'true number'],
		},
		{
			id: 'handler-attr-custom-element',
			title: 'A handler attribute works on an element with a custom element name',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							for (const isConnected of [false, true]) {
								const element = document.createElement('x-button');
								element.setAttribute('onclick', 'log(this.isConnected, typeof answer)');
								if (isConnected) document.body.append(element);
								element.click();
							}
						</script>
					</body>
				</html>`,
			expected: ['false number', 'true number'],
		},
		{
			id: 'handler-attr-scope-chain',
			title: 'Names in a handler attribute are looked up on the element, its form, the document and then the window',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<form>
							<input
								id="field"
								value="text"
								onclick="
									log('element', value);
									log('form', elements.length);
									log('document', getElementById('field') === this);
									log('window', typeof answer);
									value = 'changed';
								"
							/>
						</form>
						<script>
							var answer = 42;
							const field = document.getElementById('field');
							field.click();
							log(field.value);
						</script>
					</body>
				</html>`,
			expected: ['element text', 'form 1', 'document true', 'window number', 'changed'],
		},
		{
			id: 'handler-attr-document-scope',
			title: 'The document in the scope of a handler attribute is the document of the page',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<head>
						<title>page title</title>
					</head>
					<body>
						<button onclick="log(defaultView === window, body === document.body, document.title)">button</button>
						<script>
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['true true page title'],
		},
		{
			id: 'handler-attr-form-owner-fixed',
			title: 'The form in the scope of a handler attribute stays the one the element had when the handler was compiled',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<form target="first"><input onclick="log(target, this.form.target)" /></form>
						<form target="second" id="second"></form>
						<script>
							const input = document.querySelector('input');
							input.click();
							document.getElementById('second').append(input);
							input.click();
						</script>
					</body>
				</html>`,
			expected: ['first first', 'first second'],
		},
		{
			id: 'handler-attr-unscopables',
			title: 'Newer methods of elements, such as remove(), are not in the scope of a handler attribute',
			spec: `${DOM}#interface-parentnode`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log(typeof click, typeof remove, typeof append)">button</button>
						<script>
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['function undefined undefined'],
		},
		{
			id: 'handler-attr-named-access',
			title: 'A handler attribute and a script can use the id of an element as a global variable',
			spec: `${HTML}nav-history-apis.html#named-access-on-the-window-object`,
			html: `<!doctype html>
				<html>
					<body>
						<input id="field" value="text" />
						<button onclick="log('handler', typeof field, window.field?.value)">button</button>
						<script>
							log('script', typeof field, window.field?.value);
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['script object text', 'handler object text'],
		},
		{
			id: 'handler-attr-named-form',
			title: 'A handler attribute and a script can use the name of a form as a property of the document',
			spec: `${HTML}dom.html#dom-document-nameditem`,
			html: `<!doctype html>
				<html>
					<body>
						<form name="search"><input name="query" value="text" /></form>
						<button onclick="log('handler', document.search?.query.value)">button</button>
						<script>
							log('script', document.search?.query.value);
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['script text', 'handler text'],
		},
		{
			id: 'handler-attr-return-false',
			title: 'A handler attribute that returns false cancels the event',
			spec: `${HTML}webappapis.html#the-event-handler-processing-algorithm`,
			html: `<!doctype html>
				<html>
					<body>
						<a href="#followed" onclick="return validate(event)">link</a>
						<form onsubmit="return validate(event)"><button>submit</button></form>
						<script>
							function validate(event) {
								log('validate', event.type);
								return false;
							}
							for (const type of ['click', 'submit']) {
								document.body.addEventListener(type, (event) => {
									if (event.target.localName === 'button') return;
									log(type, event.defaultPrevented);
									event.preventDefault();
								});
							}
							document.querySelector('a').click();
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['validate click', 'click true', 'validate submit', 'submit true'],
		},
		{
			id: 'handler-attr-syntax-error',
			title: 'A syntax error in a handler attribute is reported once, when the handler is first needed',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							window.onerror = (message, source, line, column, error) => {
								log(error instanceof SyntaxError);
								return true;
							};
						</script>
						<button onclick="}">button</button>
						<script>
							const button = document.querySelector('button');
							log('parsed');
							log(button.onclick);
							button.click();
							log('end');
						</script>
					</body>
				</html>`,
			expected: ['parsed', 'true', 'null', 'end'],
			// WebKit compiles the code, and reports the error, each time the handler is needed
			native: { webkit: ['parsed', 'true', 'null', 'true', 'end'] },
		},
		{
			id: 'handler-attr-runtime-error',
			title:
				"An error thrown by a handler attribute goes to the page's window.onerror, and the next listener still runs",
			spec: `${HTML}webappapis.html#report-an-exception`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="throw new Error('oops')">button</button>
						<script>
							window.onerror = (message, source, line, column, error) => {
								log('onerror', error.message);
								return true;
							};
							const button = document.querySelector('button');
							button.addEventListener('click', () => log('next listener'));
							button.click();
						</script>
					</body>
				</html>`,
			expected: ['onerror oops', 'next listener'],
		},
		{
			id: 'handler-attr-listener-order',
			title: 'A handler attribute keeps its place among the listeners when its value changes, until it is removed',
			spec: `${HTML}webappapis.html#activate-an-event-handler`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							const button = document.createElement('button');
							button.addEventListener('click', () => log('first listener'));
							button.setAttribute('onclick', 'log("attribute")');
							button.addEventListener('click', () => log('last listener'));
							button.click();

							log('-- changed');
							button.setAttribute('onclick', 'log("changed attribute")');
							button.click();

							log('-- null');
							button.onclick = null;
							button.click();

							log('-- set again');
							button.setAttribute('onclick', 'log("new attribute")');
							button.click();
						</script>
					</body>
				</html>`,
			expected: [
				'first listener',
				'attribute',
				'last listener',
				'-- changed',
				'first listener',
				'changed attribute',
				'last listener',
				'-- null',
				'first listener',
				'last listener',
				'-- set again',
				'first listener',
				'last listener',
				'new attribute',
			],
		},
		{
			id: 'handler-attr-read-as-function',
			title: "The onclick property returns the attribute's handler as a function of the page, always the same one",
			spec: `${HTML}webappapis.html#event-handler-idl-attributes`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log(typeof answer)">button</button>
						<script>
							var answer = 42;
							const { onclick } = document.querySelector('button');
							log('same function:', onclick === document.querySelector('button').onclick);
							log('constructor:', onclick.constructor === Function);
							log(onclick.toString().replaceAll('\\n', '|'));
							onclick();
						</script>
					</body>
				</html>`,
			expected: [
				'same function: true',
				'constructor: true',
				'function onclick(event) {|log(typeof answer)|}',
				'number',
			],
		},
		{
			id: 'handler-attr-image-events',
			title: 'The onload and onerror attributes of images in the HTML run once in the page',
			spec: `${HTML}webappapis.html#handler-onload`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<body>
						<img src="image.svg" onload="log(event.type, typeof answer)" />
						<img src="missing.svg" onerror="log(event.type, typeof answer)" />
					</body>
				</html>`,
			files: {
				'image.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
				'missing.svg': { status: 404, delay: 150, body: '' },
			},
			expected: ['load number', 'error number'],
		},
		{
			id: 'handler-attr-style-load',
			title: 'The onload attribute of a style element in the HTML runs once in the page',
			spec: `${HTML}semantics.html#the-style-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
						<style onload="log(event.type, typeof answer)">
							p {
								color: red;
							}
						</style>
					</head>
					<body></body>
				</html>`,
			expected: ['load number'],
		},
		{
			id: 'handler-attr-stylesheet-events',
			title: 'The onload and onerror attributes of stylesheets in the HTML run once in the page',
			spec: `${HTML}links.html#link-type-stylesheet`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
						<link rel="stylesheet" href="style.css" onload="log(event.type, typeof answer)" />
						<link rel="stylesheet" href="missing.css" onerror="log(event.type, typeof answer)" />
					</head>
					<body></body>
				</html>`,
			files: { 'style.css': 'p { color: red }', 'missing.css': { status: 404, delay: 150, body: '' } },
			expected: ['load number', 'error number'],
		},
		{
			id: 'handler-attr-iframe-load',
			title: 'The onload attribute of an iframe in the HTML runs once in the page that contains the iframe',
			spec: `${HTML}iframe-embed-object.html#iframe-load-event-steps`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<body>
						<iframe srcdoc="<p>frame</p>" onload="log(event.type, typeof answer)"></iframe>
					</body>
				</html>`,
			expected: ['load number'],
		},
		{
			id: 'handler-attr-video-error',
			title: 'The onerror attribute of a video in the HTML runs once in the page',
			spec: `${HTML}media.html#mediaevents`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<body>
						<video src="missing.mp4" onerror="log(event.type, typeof answer)"></video>
					</body>
				</html>`,
			expected: ['error number'],
		},
		{
			id: 'handler-attr-details-toggle',
			title: 'The ontoggle attribute of an open details element in the HTML runs once in the page',
			spec: `${HTML}interactive-elements.html#the-details-element`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<body>
						<details open ontoggle="log(event.type, this.open, typeof answer)">text</details>
					</body>
				</html>`,
			expected: ['toggle true number'],
		},
		{
			id: 'handler-attr-dynamic-script-load',
			title: 'The onload attribute of a script that was added by a script runs once, on that script element',
			spec: `${HTML}webappapis.html#handler-onload`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							var script = document.createElement('script');
							script.src = 'a.js';
							script.setAttribute('onload', 'log(event.type, this === window.script, typeof answer)');
							document.body.append(script);
						</script>
					</body>
				</html>`,
			files: { 'a.js': `log('a.js');` },
			expected: ['a.js', 'load true number'],
		},
		{
			id: 'handler-attr-svg-mathml-click',
			title: 'Handler attributes also work on SVG and MathML elements',
			spec: 'https://svgwg.org/svg2-draft/interact.html#EventAttributes',
			html: `<!doctype html>
				<html>
					<body>
						<svg><rect onclick="log(this.localName, typeof answer)" /></svg>
						<math><mi onclick="log(this.localName, typeof answer)">x</mi></math>
						<script>
							var answer = 42;
							for (const selector of ['rect', 'mi']) {
								document.querySelector(selector).dispatchEvent(new MouseEvent('click'));
							}
						</script>
					</body>
				</html>`,
			expected: ['rect number', 'mi number'],
		},
	],
};

export const bodyHandlers: CaseGroup = {
	group: 'Event handler attributes of the body element',
	cases: [
		{
			id: 'body-onload-attr',
			title: 'The onload attribute of the body handles the load event of the window, with only global names in scope',
			spec: `${HTML}webappapis.html#determining-the-target-of-an-event-handler`,
			html: `<!doctype html>
				<html>
					<body onload="log(event.type, this === window, typeof answer, typeof getElementById)">
						<script>
							var answer = 42;
						</script>
					</body>
				</html>`,
			expected: ['load true number undefined'],
		},
		{
			id: 'body-onload-attr-replaced',
			title: 'window.onload replaces the onload attribute of the body, because they are the same handler',
			spec: `${HTML}webappapis.html#window-reflecting-body-element-event-handler-set`,
			html: `<!doctype html>
				<html>
					<body onload="log('attribute')">
						<script>
							log(typeof window.onload, document.body.onload === window.onload);
							window.onload = () => log('property');
						</script>
					</body>
				</html>`,
			expected: ['function true', 'property'],
		},
		{
			id: 'body-window-handler-attrs',
			title: 'Attributes of the body such as onresize and onhashchange handle events of the window',
			spec: `${HTML}webappapis.html#window-reflecting-body-element-event-handler-set`,
			html: `<!doctype html>
				<html>
					<body
						onblur="log(event.type, this === window, typeof answer)"
						onhashchange="log(event.type, this === window, typeof answer)"
						onmessage="log(event.type, this === window, typeof answer)"
						onresize="log(event.type, this === window, typeof answer)"
						onstorage="log(event.type, this === window, typeof answer)"
					>
						<script>
							var answer = 42;
							for (const type of ['blur', 'hashchange', 'message', 'resize', 'storage']) {
								window.dispatchEvent(new Event(type));
							}
						</script>
					</body>
				</html>`,
			expected: [
				'blur true number',
				'hashchange true number',
				'message true number',
				'resize true number',
				'storage true number',
			],
		},
		{
			id: 'body-window-handler-setattribute',
			title: 'An onhashchange attribute that a script sets on the body handles the event of the window',
			spec: `${HTML}webappapis.html#window-reflecting-body-element-event-handler-set`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							document.body.setAttribute('onhashchange', 'log(event.type, this === window, typeof answer)');
							window.dispatchEvent(new Event('hashchange'));
						</script>
					</body>
				</html>`,
			expected: ['hashchange true number'],
		},
		{
			id: 'body-window-handler-properties',
			title: 'Properties of the body such as onresize are the same as those of the window',
			spec: `${HTML}webappapis.html#window-reflecting-body-element-event-handler-set`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							document.body.onresize = function (event) {
								log(event.type, this === window);
							};
							log(window.onresize === document.body.onresize);
							window.dispatchEvent(new Event('resize'));
						</script>
					</body>
				</html>`,
			expected: ['true', 'resize true'],
		},
		{
			id: 'body-onerror-attr',
			title: 'The onerror attribute of the body gets the uncaught errors of the page, with five arguments',
			spec: `${HTML}webappapis.html#getting-the-current-value-of-the-event-handler`,
			html: `<!doctype html>
				<html>
					<body onerror="log(arguments.length, typeof event, typeof source, typeof lineno, typeof colno, typeof error)">
						<script>
							throw new Error('oops');
						</script>
					</body>
				</html>`,
			expected: ['5 string string number number object'],
			// WebKit passes only an event, as to other handlers
			native: { webkit: ['1 object undefined undefined undefined undefined'] },
		},
		{
			id: 'body-element-handler-attr',
			title: 'Other handler attributes of the body, such as onclick, handle events of the body element',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			html: `<!doctype html>
				<html>
					<body onclick="log(event.type, this === document.body, typeof answer)">
						<button>button</button>
						<script>
							var answer = 42;
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['click true number'],
		},
		{
			id: 'frameset-onload-attr',
			title: 'The onload attribute of a frameset handles the load event of the window',
			spec: `${HTML}webappapis.html#window-reflecting-body-element-event-handler-set`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<frameset onload="log(event.type, this === window, typeof answer)">
						<frame />
					</frameset>
				</html>`,
			expected: ['load true number'],
		},
	],
};

export const javascriptUrls: CaseGroup = {
	group: 'javascript: URLs',
	cases: [
		{
			id: 'js-url-link',
			title: 'A click on a link with a javascript: URL runs the code in the global scope of the page, in a later task',
			spec: `${HTML}browsing-the-web.html#evaluate-a-javascript:-url`,
			html: `<!doctype html>
				<html>
					<body>
						<a href="javascript:log('javascript: URL', this === window, typeof answer, typeof getElementById)">link</a>
						<script>
							var answer = 42;
							document.querySelector('a').click();
							log('clicked');
						</script>
					</body>
				</html>`,
			expected: ['clicked', 'javascript: URL true number undefined'],
			// WebKit runs the code during the click
			native: { webkit: ['javascript: URL true number undefined', 'clicked'] },
		},
		{
			id: 'js-url-area',
			title: 'A click on an area of an image map with a javascript: URL runs the code in the page',
			spec: `${HTML}links.html#following-hyperlinks-2`,
			html: `<!doctype html>
				<html>
					<body>
						<map name="map"><area href="javascript:log(typeof answer)" /></map>
						<script>
							var answer = 42;
							document.querySelector('area').click();
						</script>
					</body>
				</html>`,
			expected: ['number'],
		},
		{
			id: 'js-url-svg-link',
			title: 'A click on an SVG link with a javascript: URL runs the code in the page',
			spec: 'https://svgwg.org/svg2-draft/linking.html#AElementHrefAttribute',
			html: `<!doctype html>
				<html>
					<body>
						<svg>
							<a href="javascript:log('href', typeof answer)"><rect /></a>
							<a xlink:href="javascript:log('xlink:href', typeof answer)"><rect /></a>
						</svg>
						<script>
							var answer = 42;
							const [link, xlink] = document.querySelectorAll('svg a');
							link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
							setTimeout(() => {
								xlink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
							}, 100);
						</script>
					</body>
				</html>`,
			expected: ['href number', 'xlink:href number'],
		},
		{
			id: 'js-url-link-target-blank',
			title: 'A javascript: link with target=_blank and rel=opener runs in a new window, whose opener is the page',
			spec: `${HTML}links.html#following-hyperlinks-2`,
			html: `<!doctype html>
				<html>
					<body>
						<a target="_blank" rel="opener" href="javascript:void opener.log(typeof answer, typeof opener.answer)">link</a>
						<script>
							var answer = 42;
							document.querySelector('a').click();
							log('clicked');
						</script>
					</body>
				</html>`,
			expected: ['clicked', 'undefined number'],
			// WebKit does not run javascript: URLs of links that open a new window. It does on Linux, with the same known gap
			// as the other browsers.
			native: { webkit: ['clicked'], 'webkit on linux': 'unsupported' },
		},
		{
			id: 'js-url-link-target-frame',
			title: 'A javascript: link that targets a frame runs in the frame, whose parent is the page',
			spec: `${HTML}links.html#following-hyperlinks-2`,
			html: `<!doctype html>
				<html>
					<body>
						<iframe name="frame"></iframe>
						<a target="frame" href="javascript:void parent.log(typeof answer, typeof parent.answer)">link</a>
						<script>
							var answer = 42;
							window.addEventListener('load', () => document.querySelector('a').click());
						</script>
					</body>
				</html>`,
			expected: ['undefined number'],
		},
		{
			id: 'js-url-link-target-frame-string-result',
			title: 'A javascript: link whose result is a string replaces the document of the frame it targets',
			spec: `${HTML}browsing-the-web.html#the-javascript:-url-special-case`,
			html: `<!doctype html>
				<html>
					<body>
						<iframe name="frame"></iframe>
						<a
							target="frame"
							href="javascript:parent.log('javascript: URL'), '<script>parent.log(&quot;new document&quot;)</script>'"
							>link</a
						>
						<script>
							window.addEventListener('load', () => document.querySelector('a').click());
						</script>
					</body>
				</html>`,
			expected: ['javascript: URL', 'new document'],
			// WebKit ignores the result of javascript: URLs of links
			native: { webkit: ['javascript: URL'] },
		},
		{
			id: 'js-url-link-target-top',
			title: 'A javascript: link with target=_top runs in the page, when the page is not in a frame',
			spec: `${HTML}links.html#following-hyperlinks-2`,
			html: `<!doctype html>
				<html>
					<body>
						<a target="_top" href="javascript:log(typeof answer)">link</a>
						<script>
							var answer = 42;
							document.querySelector('a').click();
						</script>
					</body>
				</html>`,
			expected: ['number'],
		},
		{
			id: 'js-url-form-action',
			title: 'Submitting a form with a javascript: URL as its action runs the code in the page, after the submit event',
			spec: `${HTML}form-control-infrastructure.html#form-submission-algorithm`,
			html: `<!doctype html>
				<html>
					<body>
						<form action="javascript:log('action', typeof answer)"><button>submit</button></form>
						<script>
							var answer = 42;
							document.querySelector('form').addEventListener('submit', () => log('submit'));
							document.querySelector('button').click();
							log('clicked');
						</script>
					</body>
				</html>`,
			expected: ['submit', 'clicked', 'action number'],
			// WebKit runs the code during the click
			native: { webkit: ['submit', 'action number', 'clicked'] },
		},
		{
			id: 'js-url-formaction',
			title: 'Submitting a form with a javascript: URL as the formaction of the button runs the code in the page',
			spec: `${HTML}form-control-infrastructure.html#form-submission-algorithm`,
			html: `<!doctype html>
				<html>
					<body>
						<form method="post"><button formaction="javascript:log(typeof answer)">submit</button></form>
						<script>
							var answer = 42;
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			expected: ['number'],
		},
		{
			id: 'js-url-iframe-src',
			title: 'A javascript: URL as the src of an iframe in the HTML runs in the iframe, whose parent is the page',
			spec: `${HTML}iframe-embed-object.html#process-the-iframe-attributes`,
			html: `<!doctype html>
				<html>
					<head>
						<script>
							var answer = 42;
						</script>
					</head>
					<body>
						<iframe src="javascript:void parent.log(typeof answer, typeof parent.answer)"></iframe>
					</body>
				</html>`,
			expected: ['undefined number'],
		},
		{
			id: 'js-url-iframe-load-event',
			title:
				'An iframe with a javascript: URL without a result fires load when it is inserted, but not when src changes',
			spec: `${HTML}browsing-the-web.html#navigate-to-a-javascript:-url`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							const iframe = document.createElement('iframe');
							iframe.addEventListener('load', () => log('load'));
							iframe.src = 'javascript:void parent.log("inserted")';
							document.body.append(iframe);

							setTimeout(() => (iframe.src = 'javascript:void parent.log("src changed")'), 200);
							setTimeout(() => log('end'), 400);
						</script>
					</body>
				</html>`,
			settle: 500,
			expected: ['inserted', 'load', 'src changed', 'end'],
			// Chromium also fires load after the change, if the iframe was inserted with a javascript: URL
			native: { chromium: ['inserted', 'load', 'src changed', 'load', 'end'] },
		},
		{
			id: 'js-url-object-embed',
			title: 'A javascript: URL in an object or embed element does not run',
			spec: `${HTML}browsing-the-web.html#navigate-to-a-javascript:-url`,
			html: `<!doctype html>
				<html>
					<body>
						<object data="javascript:void parent.log('object')"></object>
						<embed src="javascript:void parent.log('embed')" />
						<script>
							setTimeout(() => log('end'), 300);
						</script>
					</body>
				</html>`,
			settle: 400,
			expected: ['end'],
		},
		{
			id: 'js-url-location',
			title: 'A javascript: URL assigned to the location runs in the page, in a later task',
			spec: `${HTML}nav-history-apis.html#dom-location-href`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const url = (name) => 'javascript:log("' + name + '", typeof answer); next()';
							const navigations = [
								() => (location.href = url('href')),
								() => (location = url('location')),
								() => location.assign(url('assign')),
								() => location.replace(url('replace')),
							];
							function next() {
								navigations.shift()?.();
							}
							window.addEventListener('load', () => {
								next();
								log('end of listener');
							});
						</script>
					</body>
				</html>`,
			expected: ['end of listener', 'href number', 'location number', 'assign number', 'replace number'],
		},
		...['_self', '_top', '_parent'].map((target) => ({
			id: `js-url-window-open-${target.slice(1)}`,
			title: `window.open() with a javascript: URL and the target ${target} runs the code in the page`,
			spec: `${HTML}nav-history-apis.html#window-open-steps`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							window.addEventListener('load', () => {
								window.open('javascript:log(typeof answer)', '${target}');
							});
						</script>
					</body>
				</html>`,
			expected: ['number'],
		})),
		{
			id: 'js-url-window-open-blank',
			title: 'window.open() with a javascript: URL runs the code in the new window, whose opener is the page',
			spec: `${HTML}nav-history-apis.html#window-open-steps`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							window.open('javascript:void opener.log(typeof answer, typeof opener.answer)');
						</script>
					</body>
				</html>`,
			expected: ['undefined number'],
		},
		{
			id: 'js-url-navigation-api',
			title: 'navigation.navigate() rejects javascript: URLs',
			spec: `${HTML}nav-history-apis.html#dom-navigation-navigate`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							const { committed, finished } = navigation.navigate('javascript:log("ran")');
							committed.catch((error) => log('committed', error.name));
							finished.catch((error) => log('finished', error.name));
						</script>
					</body>
				</html>`,
			expected: ['committed NotSupportedError', 'finished NotSupportedError'],
		},
		{
			id: 'js-url-meta-refresh',
			title: 'A meta refresh to a javascript: URL is ignored',
			spec: `${HTML}semantics.html#shared-declarative-refresh-steps`,
			html: `<!doctype html>
				<html>
					<head>
						<meta http-equiv="refresh" content="0;url=javascript:log('ran')" />
					</head>
					<body>
						<script>
							setTimeout(() => log('end'), 300);
						</script>
					</body>
				</html>`,
			settle: 400,
			expected: ['end'],
		},
		{
			id: 'js-url-subresource',
			title: 'A javascript: URL does not run as the URL of a script, an image or a dynamic import, which fail to load',
			spec: 'https://fetch.spec.whatwg.org/#concept-scheme-fetch',
			html: `<!doctype html>
				<html>
					<body>
						<script>
							for (const name of ['script', 'img']) {
								const element = document.createElement(name);
								element.onerror = () => log(name, 'error');
								element.src = 'javascript:log("ran")';
								document.body.append(element);
							}
							import('javascript:log("ran")').catch((error) => log('import', error.name));
						</script>
					</body>
				</html>`,
			expected: [['img error', 'import TypeError', 'script error']],
		},
		{
			id: 'js-url-stylesheet',
			title: 'A javascript: URL does not run as the URL of a stylesheet, and does not hold up the scripts after it',
			spec: 'https://fetch.spec.whatwg.org/#concept-scheme-fetch',
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="javascript:log('ran')" />
					</head>
					<body>
						<script>
							log('next script');
						</script>
					</body>
				</html>`,
			expected: ['next script'],
		},
	],
	untested: [
		{
			id: 'js-url-string-result',
			title: 'A javascript: URL of a link or the location whose result is a string replaces the page with that string',
			spec: `${HTML}browsing-the-web.html#the-javascript:-url-special-case`,
			reason:
				'Playwright loses the page in Firefox when its document is replaced like this. js-url-link-target-frame-string-result covers a frame.',
			prediction:
				"Differs: the string replaces the empty document of the fragment's realm, so the new page doesn't show up.",
		},
	],
};

export const codeInStrings: CaseGroup = {
	group: 'Code in strings: eval(), Function() and string timers',
	cases: [
		{
			id: 'string-timer-settimeout',
			title: 'setTimeout() with a string runs it as a script in the global scope of the page',
			spec: `${HTML}timers-and-user-prompts.html#timer-initialisation-steps`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							(() => {
								const local = 1;
								setTimeout('log(this === window, typeof answer, typeof local)');
							})();
							log('end of script');
						</script>
					</body>
				</html>`,
			expected: ['end of script', 'true number undefined'],
		},
		{
			id: 'string-timer-setinterval',
			title: 'setInterval() with a string runs it again and again, until the interval is cleared',
			spec: `${HTML}timers-and-user-prompts.html#timer-initialisation-steps`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							let count = 0;
							const interval = setInterval('log(++count); if (count === 3) clearInterval(interval);', 10);
						</script>
					</body>
				</html>`,
			expected: ['1', '2', '3'],
		},
		{
			id: 'string-eval',
			title: 'A direct eval() sees local variables, and an indirect one runs in the global scope of the page',
			spec: `${ECMA262}#sec-performeval`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							(() => {
								const local = 1;
								eval('log("direct", typeof answer, typeof local)');
								(0, eval)('log("indirect", typeof answer, typeof local); var declared = 1;');
							})();
							log(window.declared, eval('window') === window);
						</script>
					</body>
				</html>`,
			expected: ['direct number number', 'indirect number undefined', '1 true'],
		},
		{
			id: 'string-function-constructors',
			title: 'Functions made with the constructors of functions, async functions and generators run in the page',
			spec: `${ECMA262}#sec-createdynamicfunction`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const AsyncFunction = (async () => {}).constructor;
							const GeneratorFunction = function* () {}.constructor;
							const AsyncGeneratorFunction = async function* () {}.constructor;

							new Function('name', 'log(name, this === window, typeof answer)')('Function');
							new AsyncFunction('log("AsyncFunction", typeof answer)')();
							new GeneratorFunction('log("GeneratorFunction", typeof answer)')().next();
							new AsyncGeneratorFunction('log("AsyncGeneratorFunction", typeof answer)')().next();
						</script>
					</body>
				</html>`,
			expected: [
				'Function true number',
				'AsyncFunction number',
				'GeneratorFunction number',
				'AsyncGeneratorFunction number',
			],
		},
		{
			id: 'string-function-from-elements',
			title: 'The Function constructor that is reached through an element is the one of the page',
			spec: `${ECMA262}#sec-createdynamicfunction`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const objects = { document, body: document.body, element: document.createElement('p') };
							for (const [name, object] of Object.entries(objects)) {
								const { constructor: Function } = object.constructor;
								new Function('name', 'log(name, this === window, typeof answer)')(name);
							}
						</script>
					</body>
				</html>`,
			expected: ['document true number', 'body true number', 'element true number'],
		},
		{
			id: 'string-function-from-globals',
			title: 'The Function constructor that is reached through a browser API is the one of the page',
			spec: `${ECMA262}#sec-createdynamicfunction`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							const functions = {
								setTimeout,
								fetch,
								requestAnimationFrame,
								matchMedia,
								MutationObserver,
								ResizeObserver,
								IntersectionObserver,
							};
							for (const [name, { constructor: Function }] of Object.entries(functions)) {
								new Function('name', 'log(name, this === window, typeof answer)')(name);
							}
						</script>
					</body>
				</html>`,
			expected: [
				'setTimeout true number',
				'fetch true number',
				'requestAnimationFrame true number',
				'matchMedia true number',
				'MutationObserver true number',
				'ResizeObserver true number',
				'IntersectionObserver true number',
			],
		},
	],
	untested: [
		{
			id: 'shadow-realm',
			title: 'ShadowRealm runs code from a string or a module in a new realm without the DOM',
			spec: 'https://tc39.es/proposal-shadowrealm/#sec-shadowrealm-constructor',
			reason: 'A proposal that none of the three browsers has shipped.',
			prediction: "Works: the constructor of the fragment's realm would be used as is.",
		},
	],
};

export const handlerPolicies: CaseGroup = {
	group: 'Content Security Policy and Trusted Types for handler attributes, javascript: URLs and code in strings',
	cases: [
		{
			id: 'csp-meta-string-compilation',
			title: "A policy in a meta element without 'unsafe-eval' makes eval() and Function() throw an EvalError",
			spec: `${CSP}#can-compile-strings`,
			html: `<!doctype html>
				<html>
					<head>
						<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'" />
					</head>
					<body>
						<script>
							for (const compile of [eval, Function]) {
								try {
									compile('1');
									log(compile.name, 'compiled');
								} catch (error) {
									log(compile.name, error.name);
								}
							}
						</script>
					</body>
				</html>`,
			expected: ['eval EvalError', 'Function EvalError'],
		},
		{
			id: 'csp-meta-string-timer',
			title:
				"A policy in a meta element without 'unsafe-eval' makes setTimeout() with a string do nothing and return 0",
			spec: `${HTML}timers-and-user-prompts.html#timer-initialisation-steps`,
			html: `<!doctype html>
				<html>
					<head>
						<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'" />
					</head>
					<body>
						<script>
							log(setTimeout('log("ran")'));
							setTimeout(() => log('end'), 100);
						</script>
					</body>
				</html>`,
			expected: ['0', 'end'],
		},
		{
			id: 'csp-handler-attr-blocked',
			title: "script-src-attr 'none' blocks handler attributes, and reports each on its element when it is set",
			spec: `${CSP}#should-block-inline`,
			...policy("script-src 'unsafe-inline'; script-src-attr 'none'"),
			html: `<!doctype html>
				<html>
					<body>
						<script>
							document.addEventListener('securitypolicyviolation', ({ target, effectiveDirective }) => {
								log(target.id, effectiveDirective);
							});
						</script>
						<button id="parsed" onclick="log('ran')">button</button>
						<button id="changed">button</button>
						<script>
							setTimeout(() => {
								const changed = document.getElementById('changed');
								changed.setAttribute('onclick', 'log("ran")');
								log(changed.onclick);
							}, 100);
						</script>
					</body>
				</html>`,
			expected: ['parsed script-src-attr', 'null', 'changed script-src-attr'],
			// WebKit checks the policy, and reports the violation, only when the handler is needed
			native: { webkit: ['null', 'changed script-src-attr'] },
		},
		{
			id: 'csp-handler-attr-hash',
			title:
				"'unsafe-hashes' allows only the handler attributes whose hash is in the policy, and a nonce does not count",
			spec: `${CSP}#unsafe-hashes-usage`,
			...policy("script-src 'nonce-abc' 'unsafe-hashes' 'sha256-fx7E/gNtyA2DfnVgU5O8W00IHemmpgGjFT/WQyqm4KU='"),
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log('allowed')">button</button>
						<button onclick="log('not in the policy')">button</button>
						<button nonce="abc" onclick="log('nonce')">button</button>
						<script nonce="abc">
							for (const button of document.querySelectorAll('button')) button.click();
							log('end');
						</script>
					</body>
				</html>`,
			expected: ['allowed', 'end'],
		},
		{
			id: 'csp-js-url-blocked',
			title: 'A policy without inline scripts blocks javascript: URLs of links and of the location',
			spec: `${CSP}#should-block-navigation-request`,
			...policy("script-src 'self'"),
			html: `<!doctype html>
				<html>
					<body>
						<a href="javascript:log('link ran')">link</a>
						<script src="a.js"></script>
					</body>
				</html>`,
			files: {
				'a.js': `
					document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) => log(effectiveDirective));
					document.querySelector('a').click();
					setTimeout(() => (location.href = 'javascript:log("location ran")'), 100);
					setTimeout(() => log('end'), 300);`,
			},
			settle: 400,
			expected: ['script-src-elem', 'script-src-elem', 'end'],
		},
		{
			id: 'csp-js-url-hash',
			title: "'unsafe-hashes' allows the javascript: URLs whose hash is in the policy",
			spec: `${CSP}#unsafe-hashes-usage`,
			...policy("script-src 'self' 'unsafe-hashes' 'sha256-G7TuFn10319PrmYmf9gBYff3fgBf9BfNRLxkVGMoxbM='"),
			html: `<!doctype html>
				<html>
					<body>
						<a href="javascript:log('allowed')">link</a>
						<script src="a.js"></script>
					</body>
				</html>`,
			files: { 'a.js': `document.querySelector('a').click();` },
			expected: ['allowed'],
		},
		{
			id: 'tt-handler-attr-exempt',
			title: 'Trusted Types reject a string for setAttribute("onclick"), but allow handlers of the HTML and of clones',
			spec: `${TRUSTED_TYPES}#get-trusted-type-compliant-attribute-value`,
			...policy("require-trusted-types-for 'script'"),
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="log('ran', typeof answer)">button</button>
						<script>
							var answer = 42;
							const button = document.querySelector('button');
							button.click();
							button.cloneNode(true).click();
							try {
								button.setAttribute('onclick', 'log("string")');
							} catch (error) {
								log(error.name, error instanceof TypeError);
							}
							const policy = trustedTypes.createPolicy('page', { createScript: (code) => code });
							button.setAttribute('onclick', policy.createScript('log("trusted", typeof answer)'));
							button.click();
						</script>
					</body>
				</html>`,
			expected: ['ran number', 'ran number', 'TypeError true', 'trusted number'],
		},
		{
			id: 'tt-js-url-default-policy',
			title: 'Trusted Types pass the code of a javascript: URL through the default policy',
			spec: `${CSP}#should-block-navigation-request`,
			...policy("require-trusted-types-for 'script'"),
			html: `<!doctype html>
				<html>
					<body>
						<a href="javascript:log('original')">link</a>
						<script>
							trustedTypes.createPolicy('default', {
								createScript: (code) => code.replace('original', 'from the default policy'),
							});
							document.querySelector('a').click();
						</script>
					</body>
				</html>`,
			expected: ['from the default policy'],
		},
	],
	untested: [
		{
			id: 'csp-handlers-strict-host',
			title: 'The policy of the app shell does not apply to handler attributes and javascript: URLs of the page',
			spec: `${CSP}#should-block-inline`,
			reason: 'The harness has no way to send a policy with the app shell.',
			prediction:
				"Works, checked by hand in all three browsers: the library runs the handlers in the fragment's realm. The browser still reports a violation for those of a pierced fragment.",
		},
		{
			id: 'tt-handlers-strict-host',
			title: 'Trusted Types that the app shell requires do not apply to setAttribute("onclick") in the page',
			spec: `${TRUSTED_TYPES}#get-trusted-type-compliant-attribute-value`,
			reason: 'The harness has no way to send a policy with the app shell.',
			prediction:
				"Differs: `setAttribute()` throws, because the check uses the policy of the element's document, which is the one of the app shell.",
		},
	],
};

export const dynamicImports: CaseGroup = {
	group: 'import() and import.meta in handlers, strings and scripts',
	cases: [
		{
			id: 'import-in-handler-attr',
			title: 'import() in a handler attribute loads a module of the page, relative to the URL of the page',
			spec: `${HTML}webappapis.html#hostloadimportedmodule`,
			html: `<!doctype html>
				<html>
					<body>
						<button onclick="import('./module.js').then(({ path }) => log('imported', path))">button</button>
						<script>
							var answer = 42;
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			files: {
				'module.js': `
					export const path = new URL(import.meta.url).pathname;
					log('module', typeof answer);`,
			},
			expected: ['module number', 'imported /script-execution/import-in-handler-attr/module.js'],
		},
		{
			id: 'import-in-handler-attr-import-map',
			title: 'import() in a handler attribute uses the import map and the modules of the page',
			spec: `${HTML}webappapis.html#hostloadimportedmodule`,
			html: `<!doctype html>
				<html>
					<head>
						<script type="importmap">
							{ "imports": { "counter": "./counter.js" } }
						</script>
					</head>
					<body>
						<button onclick="import('counter').then(({ increment }) => log('handler', increment()))">button</button>
						<script type="module">
							import { increment } from 'counter';
							log('module', increment());
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			files: {
				'counter.js': `
					let count = 0;
					export const increment = () => ++count;`,
			},
			expected: ['module 1', 'handler 2'],
		},
		{
			id: 'import-in-js-url',
			title: 'import() in a javascript: URL loads a module of the page, relative to the URL of the page',
			spec: `${HTML}webappapis.html#hostloadimportedmodule`,
			html: `<!doctype html>
				<html>
					<body>
						<a href="javascript:void import('./module.js').then(({ path }) => log('imported', path))">link</a>
						<script>
							var answer = 42;
							document.querySelector('a').click();
						</script>
					</body>
				</html>`,
			files: {
				'module.js': `
					export const path = new URL(import.meta.url).pathname;
					log('module', typeof answer);`,
			},
			expected: ['module number', 'imported /script-execution/import-in-js-url/module.js'],
		},
		{
			id: 'import-in-inline-script-strings',
			title: 'import() in an inline script, and in code it runs from strings, is relative to the URL of the page',
			spec: `${HTML}webappapis.html#hostloadimportedmodule`,
			html: `<!doctype html>
				<html>
					<body>
						<script>
							var answer = 42;
							var logImport = (name) => (module) => log(name, module.path);
							import('./module.js')
								.then(logImport('script'))
								.then(() => eval('import("./module.js")'))
								.then(logImport('eval'))
								.then(() => new Function('return import("./module.js")')())
								.then(logImport('Function'))
								.then(() => setTimeout('import("./module.js").then(logImport("setTimeout"))'));
						</script>
					</body>
				</html>`,
			files: {
				'module.js': `
					export const path = new URL(import.meta.url).pathname;
					log('module', typeof answer);`,
			},
			expected: [
				'module number',
				'script /script-execution/import-in-inline-script-strings/module.js',
				'eval /script-execution/import-in-inline-script-strings/module.js',
				'Function /script-execution/import-in-inline-script-strings/module.js',
				'setTimeout /script-execution/import-in-inline-script-strings/module.js',
			],
		},
		{
			id: 'import-in-external-script-strings',
			title: 'import() in an external script, and in code it runs from strings, is relative to the URL of the script',
			spec: `${HTML}webappapis.html#hostloadimportedmodule`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="scripts/a.js"></script>
					</body>
				</html>`,
			files: {
				'scripts/a.js': `
					var answer = 42;
					var logImport = (name) => (module) => log(name, module.path);
					import('./module.js')
						.then(logImport('script'))
						.then(() => eval('import("./module.js")'))
						.then(logImport('eval'))
						.then(() => new Function('return import("./module.js")')())
						.then(logImport('Function'));`,
				'scripts/module.js': `
					export const path = new URL(import.meta.url).pathname;
					log('module', typeof answer);`,
			},
			expected: [
				'module number',
				'script /script-execution/import-in-external-script-strings/scripts/module.js',
				'eval /script-execution/import-in-external-script-strings/scripts/module.js',
				'Function /script-execution/import-in-external-script-strings/scripts/module.js',
			],
		},
		{
			id: 'import-in-external-script-string-timer',
			title: 'import() in a string that an external script passes to setTimeout() is relative to the URL of the script',
			spec: `${HTML}timers-and-user-prompts.html#timer-initialisation-steps`,
			html: `<!doctype html>
				<html>
					<body>
						<script src="scripts/a.js"></script>
					</body>
				</html>`,
			files: {
				'scripts/a.js': `setTimeout('import("./module.js")');`,
				'scripts/module.js': `log('next to the script');`,
				'module.js': `log('next to the page');`,
			},
			expected: ['next to the script'],
			// Chromium and WebKit use the URL of the page instead
			native: { chromium: ['next to the page'], webkit: ['next to the page'] },
		},
		{
			id: 'import-in-handler-attr-with-base',
			title: 'import() in a handler attribute is relative to the base element',
			spec: `${HTML}urls-and-fetching.html#document-base-url`,
			html: `<!doctype html>
				<html>
					<head>
						<base href="assets/" />
					</head>
					<body>
						<button onclick="import('./module.js')">button</button>
						<script>
							document.querySelector('button').click();
						</script>
					</body>
				</html>`,
			files: {
				'module.js': `log('next to the page');`,
				'assets/module.js': `log('in the base directory');`,
			},
			expected: ['in the base directory'],
			// Chromium and WebKit use the URL of the page instead
			native: { chromium: ['next to the page'], webkit: ['next to the page'] },
		},
		{
			id: 'import-meta-url-with-base',
			title: 'import.meta.url of an inline module is the URL of the base element',
			spec: `${HTML}urls-and-fetching.html#document-base-url`,
			html: `<!doctype html>
				<html>
					<head>
						<base href="assets/" />
					</head>
					<body>
						<script type="module">
							log(new URL(import.meta.url).pathname);
							log(new URL(import.meta.resolve('./module.js')).pathname);
						</script>
					</body>
				</html>`,
			expected: [
				'/script-execution/import-meta-url-with-base/assets/',
				'/script-execution/import-meta-url-with-base/assets/module.js',
			],
		},
		{
			id: 'import-meta-url',
			title: 'import.meta.url is the URL of the page in an inline module, and of the file in an external one',
			spec: `${HTML}webappapis.html#hostgetimportmetaproperties`,
			html: `<!doctype html>
				<html>
					<body>
						<script type="module">
							log('inline', import.meta.url === location.href);
						</script>
						<script type="module" src="scripts/a.js"></script>
					</body>
				</html>`,
			files: { 'scripts/a.js': `log('external', new URL(import.meta.url).pathname);` },
			expected: ['inline true', 'external /script-execution/import-meta-url/scripts/a.js'],
		},
		{
			id: 'import-meta-resolve',
			title: 'import.meta.resolve() uses the import map of the page and the URL of the module',
			spec: `${HTML}webappapis.html#hostgetimportmetaproperties`,
			html: `<!doctype html>
				<html>
					<head>
						<script type="importmap">
							{ "imports": { "library": "./vendor/library.js" } }
						</script>
					</head>
					<body>
						<script type="module">
							log('inline', new URL(import.meta.resolve('library')).pathname);
							log('inline', new URL(import.meta.resolve('./b.js')).pathname);
						</script>
						<script type="module" src="scripts/a.js"></script>
					</body>
				</html>`,
			files: {
				'scripts/a.js': `
					log('external', new URL(import.meta.resolve('library')).pathname);
					log('external', new URL(import.meta.resolve('./b.js')).pathname);`,
			},
			expected: [
				'inline /script-execution/import-meta-resolve/vendor/library.js',
				'inline /script-execution/import-meta-resolve/b.js',
				'external /script-execution/import-meta-resolve/vendor/library.js',
				'external /script-execution/import-meta-resolve/scripts/b.js',
			],
		},
	],
	untested: [
		{
			id: 'import-defer',
			title: 'A module imported with import defer runs when one of its exports is first used',
			spec: 'https://tc39.es/proposal-defer-import-eval/#sec-ContinueDynamicImport',
			reason: 'A proposal that none of the three browsers has shipped: the import is a SyntaxError in all of them.',
			prediction: "Works: the browser loads modules in the fragment's realm by itself.",
		},
	],
};
