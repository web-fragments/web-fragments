import type { CaseGroup } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';

/** Logs which of the marked elements are in the document. */
const see = `
	const see = (name) => log(name + ' sees', [...document.querySelectorAll('[data-part]')].map((e) => e.id).join(' '));`;

/**
 * Servers often send the start of a page before they have the data for the rest. The rest of these pages is only sent once
 * a script of the first part has asked for it, so a page logs "too late" if that script had to wait for the whole page.
 */
export const htmlInParts: CaseGroup = {
	group: 'HTML that arrives in parts',
	cases: [
		{
			id: 'parts-inline-script',
			title: 'An inline script runs before the rest of the page has arrived, and sees only what is before it',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="a" data-part></p>
						<script>${see}
							see('first');
							fetch('more');
						</script>
						<!--wait-for:more-->
						<p id="b" data-part></p>
						<script>
							log('{{waited}}');
							see('second');
						</script>
						<p id="c" data-part></p>
					</body>
				</html>`,
			expected: ['first sees a', 'in time', 'second sees a b'],
		},
		{
			id: 'parts-external-script',
			title: 'A parser-blocking external script runs before the rest of the page has arrived',
			spec: `${HTML}scripting.html#script-processing-src-prepare`,
			html: `<!doctype html>
				<html>
					<body>
						<script>${see}
						</script>
						<p id="a" data-part></p>
						<script src="external.js"></script>
						<p id="b" data-part></p>
						<script>
							see('inline');
						</script>
						<!--wait-for:more-->
						<p id="c" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			files: { 'external.js': { body: `see('external'); fetch('more');`, delay: 100 } },
			expected: ['external sees a', 'inline sees a b', 'in time', 'last sees a b c'],
		},
		{
			id: 'parts-async-script',
			title: 'An async script runs before the rest of the page has arrived',
			spec: `${HTML}scripting.html#attr-script-async`,
			html: `<!doctype html>
				<html>
					<body>
						<script>${see}
						</script>
						<script async src="async.js"></script>
						<p id="a" data-part></p>
						<!--wait-for:more-->
						<p id="b" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			files: { 'async.js': { body: `see('async'); fetch('more');`, delay: 100 } },
			expected: ['async sees a', 'in time', 'last sees a b'],
		},
		{
			id: 'parts-async-module',
			title: 'An async module runs before the rest of the page has arrived',
			spec: `${HTML}scripting.html#script-processing-module-async`,
			html: `<!doctype html>
				<html>
					<body>
						<script>${see}
						</script>
						<p id="a" data-part></p>
						<script async type="module">
							import './dependency.js';
							see('module');
							fetch('more');
						</script>
						<p id="b" data-part></p>
						<!--wait-for:more-->
						<p id="c" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			files: { 'dependency.js': { body: `log('dependency');`, delay: 100 } },
			expected: ['dependency', 'module sees a b', 'in time', 'last sees a b c'],
		},
		{
			id: 'parts-defer-and-module',
			title: 'Defer scripts and modules wait until the rest of the page has arrived, however long that takes',
			spec: `${HTML}parsing.html#the-end`,
			html: `<!doctype html>
				<html>
					<head>
						<script>${see}
							document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
							addEventListener('load', () => log('load'));
						</script>
						<script defer src="defer.js"></script>
						<script type="module">
							see('module');
						</script>
					</head>
					<body>
						<p id="a" data-part></p>
						<script>
							setTimeout(() => {
								log('timer', document.readyState);
								fetch('more');
							}, 100);
						</script>
						<!--wait-for:more-->
						<p id="b" data-part></p>
						<script>
							log('{{waited}}');
						</script>
					</body>
				</html>`,
			files: { 'defer.js': `see('defer');` },
			expected: ['timer loading', 'in time', 'defer sees a b', 'module sees a b', 'DOMContentLoaded', 'load'],
		},
		{
			id: 'parts-dynamic-script',
			title: 'A script that code inserts runs before the rest of the page has arrived',
			spec: `${HTML}scripting.html#script-processing-src`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="a" data-part></p>
						<script>${see}
							const script = document.createElement('script');
							script.src = 'inserted.js';
							script.onload = () => {
								log('load event');
								fetch('more');
							};
							document.head.append(script);
						</script>
						<p id="b" data-part></p>
						<!--wait-for:more-->
						<p id="c" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			files: { 'inserted.js': { body: `see('inserted');`, delay: 100 } },
			expected: ['inserted sees a b', 'load event', 'in time', 'last sees a b c'],
		},
		{
			id: 'parts-events',
			title: 'The page reacts to events before the rest of it has arrived',
			spec: `${HTML}webappapis.html#event-loop-processing-model`,
			html: `<!doctype html>
				<html>
					<body>
						<button id="listener">listener</button>
						<button id="attribute" onclick="log('attribute', this.id)">attribute</button>
						<script>
							document.getElementById('listener').addEventListener('click', () => log('listener'));
							setTimeout(() => {
								document.getElementById('listener').click();
								document.getElementById('attribute').click();
								fetch('more');
							});
						</script>
						<!--wait-for:more-->
						<script>
							log('{{waited}}');
						</script>
					</body>
				</html>`,
			expected: ['listener', 'attribute attribute', 'in time'],
		},
		{
			id: 'parts-open-elements',
			title: 'The rest of the page continues in the elements that are still open, and does not replace them',
			spec: `${HTML}parsing.html#the-stack-of-open-elements`,
			html: `<!doctype html>
				<html>
					<body>
						<main id="main">
							<ul id="list">
								<li id="first">1</li>
								<li id="second">2
									<script>
										const list = document.getElementById('list');
										const second = document.getElementById('second');
										list.dataset.changed = 'yes';
										log(list.children.length, second.lastElementChild === document.currentScript);
										fetch('more');
									</script>
									<!--wait-for:more-->
									<b>bold</b>
								</li>
								<li id="third">3</li>
							</ul>
							<script>
								log('{{waited}}');
								log(list === document.getElementById('list'), list.dataset.changed, list.children.length);
								log(second.lastElementChild.localName, list.parentNode === document.getElementById('main'));
							</script>
						</main>
					</body>
				</html>`,
			expected: ['2 true', 'in time', 'true yes 3', 'b true'],
		},
		{
			id: 'parts-changed-by-script',
			title: 'A script can move an element that is still open, and the rest of its content follows it',
			spec: `${HTML}parsing.html#appropriate-place-for-inserting-a-node`,
			html: `<!doctype html>
				<html>
					<body>
						<header id="header"></header>
						<div id="open">
							<script>
								const open = document.getElementById('open');
								document.getElementById('header').append(open);
								fetch('more');
							</script>
							<!--wait-for:more-->
							<i id="late"></i>
						</div>
						<script>
							log('{{waited}}');
							log(document.getElementById('late').parentNode === open, open.parentNode.id);
						</script>
					</body>
				</html>`,
			expected: ['in time', 'true header'],
		},
		{
			id: 'parts-mutation-observer',
			title: 'A mutation observer is told about the rest of the page when it arrives, and only then',
			spec: 'https://dom.spec.whatwg.org/#mutation-observers',
			html: `<!doctype html>
				<html>
					<body>
						<script>
							new MutationObserver((records) => {
								for (const { addedNodes } of records) {
									for (const node of addedNodes) if (node.localName === 'p') log('added', node.id);
								}
							}).observe(document, { childList: true, subtree: true });
						</script>
						<p id="a"></p>
						<script>
							setTimeout(() => {
								log('timer');
								fetch('more');
							}, 100);
						</script>
						<!--wait-for:more-->
						<p id="b"></p>
						<script>
							log('{{waited}}');
						</script>
					</body>
				</html>`,
			expected: ['added a', 'timer', 'added b', 'in time'],
		},
		{
			id: 'parts-template-for',
			title: 'A template that arrives late fills in an earlier part of the page as it arrives',
			spec: `${HTML}scripting.html#attr-template-for`,
			html: `<!doctype html>
				<html>
					<body>
						<p id="target"><?start name="content">loading<?end></p>
						<script>
							const target = document.getElementById('target');
							log(target.textContent);
							fetch('more');
						</script>
						<!--wait-for:more-->
						<template for="content"><b>1</b><script>log('{{waited}}'); log(target.textContent); fetch('rest');</script>
						<!--wait-for:rest--><b>2</b></template>
						<script>
							log('{{waited}}');
							log([...target.children].map((child) => child.localName).join(' '));
						</script>
					</body>
				</html>`,
			expected: [
				'loading',
				'in time',
				"1log('in time'); log(target.textContent); fetch('rest');",
				'in time',
				'b script b',
			],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'parts-document-write',
			title: 'document.write() while the rest of the page is on its way writes before it',
			spec: `${HTML}dynamic-markup-insertion.html#document.write()`,
			html: `<!doctype html>
				<html>
					<body>
						<script>${see}
							document.write('<p id="written" data-part></p><script>see("written")</' + 'script>');
							see('writer');
							fetch('more');
						</script>
						<!--wait-for:more-->
						<p id="a" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			expected: ['written sees written', 'writer sees written', 'in time', 'last sees written a'],
		},
		{
			id: 'parts-three',
			title: 'A page can arrive in any number of parts, and each script runs as soon as its part is there',
			spec: `${HTML}parsing.html#scriptEndTag`,
			html: `<!doctype html>
				<html>
					<body>
						<script>${see}
						</script>
						<p id="a" data-part></p>
						<script>
							see('first');
							fetch('second');
						</script>
						<!--wait-for:second-->
						<p id="b" data-part></p>
						<script src="external.js"></script>
						<!--wait-for:third-->
						<p id="c" data-part></p>
						<script>
							log('{{waited}}');
							see('last');
						</script>
					</body>
				</html>`,
			files: { 'external.js': `see('external'); fetch('third');` },
			expected: ['first sees a', 'external sees a b', 'in time', 'last sees a b c'],
		},
		{
			id: 'parts-stylesheet',
			title: 'A script waits for the stylesheet before it, but not for the rest of the page',
			spec: `${HTML}semantics.html#has-no-style-sheet-that-is-blocking-scripts`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="slow.css" />
					</head>
					<body>
						<p id="styled">text</p>
						<script>
							log(document.getElementById('styled').offsetHeight, !!document.getElementById('later'));
							fetch('more');
						</script>
						<!--wait-for:more-->
						<p id="later">text</p>
						<script>
							log('{{waited}}');
						</script>
					</body>
				</html>`,
			files: { 'slow.css': { body: '#styled { height: 123px; }', delay: 100 } },
			expected: ['123 false', 'in time'],
		},
		{
			id: 'parts-preload-after-stylesheet',
			title: 'While the browser waits for a stylesheet, it already downloads the files after it',
			spec: `${HTML}parsing.html#speculative-html-parsing`,
			html: `<!doctype html>
				<html>
					<head>
						<link rel="stylesheet" href="slow.css" />
						<link rel="stylesheet" href="more.css" />
						<script src="external.js"></script>
						<!--wait-for:more.css-->
					</head>
					<body>
						<script>
							log('{{waited}}');
						</script>
					</body>
				</html>`,
			files: { 'slow.css': { body: '', delay: 1500 }, 'external.js': `log('external');` },
			expected: ['external', 'in time'],
		},
	],
};
