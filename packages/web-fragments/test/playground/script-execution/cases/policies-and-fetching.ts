// cspell:ignore coep credentialless insertadjacenthtml nonceable nosniff prerendered prerenderingchange webappapis
import { createHash } from 'node:crypto';
import type { CaseFile, CaseGroup, CaseRequest } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';
const FETCH = 'https://fetch.spec.whatwg.org/';
const CSP = 'https://w3c.github.io/webappsec-csp/';
const TRUSTED_TYPES = 'https://w3c.github.io/trusted-types/dist/spec/';
const SRI = 'https://w3c.github.io/webappsec-subresource-integrity/';

/** Policy headers that both the page's response and the fragment realm's document have. */
const policy = (headers: Record<string, string>) => ({ headers, fragmentRealmHeaders: headers });
const csp = (value: string) => policy({ 'content-security-policy': value });

const sha256 = (text: string) => `sha256-${createHash('sha256').update(text).digest('base64')}`;

let requestCount = 0;

/**
 * A file that the browser may not cache, and that leaves a cookie `<name>-<number>` for each request, so that the page
 * can count the requests with `document.cookie.split(name).length - 1`.
 */
const counted =
	(name: string, body: string, { headers, ...rest }: Partial<CaseFile> = {}) =>
	(): CaseFile => ({
		body,
		...rest,
		headers: { 'cache-control': 'no-store', 'set-cookie': `${name}-${++requestCount}=1; Path=/`, ...headers },
	});

/**
 * The files `report`, which receives the violation reports of a page, and `report-count`, which has their number.
 * Firefox ignores cookies in the response to a report, so the server counts them for each browser and mode.
 */
const reportEndpoint = () => {
	const counts = new Map<string, number>();
	const sender = ({ headers }: CaseRequest) =>
		[headers['x-forwarded-host'] ?? headers.host, headers['user-agent']].join(' ');
	return {
		report: (request: CaseRequest): CaseFile => {
			counts.set(sender(request), (counts.get(sender(request)) ?? 0) + 1);
			return { body: '' };
		},
		'report-count': (request: CaseRequest): CaseFile => {
			const count = counts.get(sender(request)) ?? 0;
			counts.delete(sender(request));
			return { body: String(count), headers: { 'cache-control': 'no-store' } };
		},
	};
};

/** A page that leaves a cookie with the Sec-Purpose header of the request, which says that it was prefetched. */
const prefetchedPage = ({ headers, url }: CaseRequest): CaseFile => ({
	body: '<!doctype html><title>next page</title>',
	headers: { 'set-cookie': `${url.pathname.split('/').pop()}=${String(headers['sec-purpose'])}; Path=/` },
});

/** WebKit prefetches only https: URLs, and Firefox has no speculation rules. */
const speculationRulesSupport = { firefox: 'unsupported', webkit: 'unsupported' } as const;

const hashedClassic = `
			log('ran: the hash matches ✓');
		`;
const hashedImportMap = `{ "imports": { "dependency": "./dependency.js" } }`;
const hashedModule1 = `
			import './slow.js';
			log('first module');
		`;
const hashedModule2 = `
			log('second module');
		`;
const integrityScript = `log('a.js ran');`;

export const policiesAndFetching: CaseGroup = {
	group: 'CSP, Trusted Types, integrity and fetching',
	cases: [
		// Which policies apply to a page

		{
			id: 'csp-response-header',
			title: "The Content-Security-Policy header of the page's own response decides which scripts run",
			spec: `${HTML}browsers.html#creating-a-policy-container-from-a-fetch-response`,
			headers: { 'content-security-policy': "script-src 'nonce-a'" },
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						log('first');
					</script>
					<script>
						log('inline without a nonce');
					</script>
					<script src="a.js"></script>
					<script nonce="a">
						log('last');
					</script>
				</body>
			</html>`,
			files: { 'a.js': `log('external without a nonce');` },
			expected: ['first', 'last'],
		},
		{
			id: 'policies-from-response-headers',
			title: "Referrer-Policy, Integrity-Policy and trusted-types come from the headers of the page's own response",
			spec: `${HTML}browsers.html#creating-a-policy-container-from-a-fetch-response`,
			headers: {
				'content-security-policy': 'trusted-types allowed',
				'integrity-policy': 'blocked-destinations=(script)',
				'referrer-policy': 'no-referrer',
			},
			html: `<!doctype html>
			<html>
				<body>
					<script>
						try {
							trustedTypes.createPolicy('other', {});
							log('trusted-types: policy created');
						} catch (error) {
							log('trusted-types:', error.name);
						}
					</script>
					<script src="a.js"></script>
					<script type="module">
						log('Referrer-Policy:', await (await fetch('referrer.txt')).text());
					</script>
				</body>
			</html>`,
			files: {
				'a.js': `log('Integrity-Policy: script without integrity ran');`,
				'referrer.txt': ({ headers }) => ({ body: headers.referer ? 'sent a referrer' : 'no referrer' }),
			},
			expected: ['trusted-types: TypeError', 'Referrer-Policy: no referrer'],
		},
		{
			id: 'csp-default-src',
			title: 'default-src governs scripts if the policy has no script-src: inline scripts are blocked, too',
			spec: `${CSP}#directive-default-src`,
			...csp("default-src 'self'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="a.js"></script>
					<script>
						log('inline');
					</script>
					<script src="b.js"></script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');`, 'b.js': `log('b.js');` },
			expected: ['a.js', 'b.js'],
		},
		{
			id: 'csp-deferred-script-and-slow-image',
			title: 'With a policy, the load event waits for an image that is slower than the deferred scripts',
			spec: `${HTML}parsing.html#the-end`,
			...csp("script-src 'self' 'unsafe-inline'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						addEventListener('load', () => log('load, image complete: ' + document.querySelector('img').complete));
					</script>
					<img src="slow.svg" alt="" />
					<script type="module" src="a.js"></script>
				</body>
			</html>`,
			files: {
				'a.js': `log('module');`,
				'slow.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />', delay: 400 },
			},
			expected: ['module', 'load, image complete: true'],
		},
		{
			id: 'csp-script-src-elem',
			title:
				'script-src-elem overrides script-src for script elements; a blocked script fires error, and parsing goes on',
			spec: `${CSP}#directive-script-src-elem`,
			...csp("script-src 'none'; script-src-elem 'self' 'unsafe-inline'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="same-origin" src="a.js"></script>
					<script id="cross-origin" src="{{cross-origin}}/script-execution/csp-script-src-elem/b.js"></script>
					<script>
						log('next script');
					</script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');`, 'b.js': `log('b.js');` },
			expected: ['a.js', 'error event of cross-origin', 'next script'],
			native: {
				// WebKit doesn't wait for the error event of a script that the policy blocks
				webkit: ['a.js', ['next script', 'error event of cross-origin']],
			},
		},
		{
			id: 'csp-frame-ancestors',
			title: "frame-ancestors 'none' doesn't affect a page that isn't framed",
			spec: `${CSP}#directive-frame-ancestors`,
			...csp("frame-ancestors 'none'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('ran');
					</script>
				</body>
			</html>`,
			expected: ['ran'],
		},
		{
			id: 'x-frame-options-deny',
			title: "X-Frame-Options: DENY doesn't affect a page that isn't framed",
			spec: `${HTML}speculative-loading.html#the-x-frame-options-header`,
			...policy({ 'x-frame-options': 'DENY' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('ran');
					</script>
				</body>
			</html>`,
			expected: ['ran'],
		},
		{
			id: 'csp-meta',
			title: 'A <meta> policy in the head applies to the scripts after it, not to those before it',
			spec: `${HTML}semantics.html#attr-meta-http-equiv-content-security-policy`,
			html: `<!doctype html>
			<html>
				<head>
					<script>
						log('before the meta element');
					</script>
					<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-a'" />
					<script>
						log('after it, without a nonce');
					</script>
					<script nonce="a">
						log('after it, with the nonce');
					</script>
				</head>
				<body></body>
			</html>`,
			expected: ['before the meta element', 'after it, with the nonce'],
		},
		{
			id: 'csp-meta-added-by-script',
			title: 'A <meta> policy that a script adds to the head applies from then on',
			spec: `${HTML}semantics.html#attr-meta-http-equiv-content-security-policy`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const meta = document.createElement('meta');
						meta.httpEquiv = 'Content-Security-Policy';
						meta.content = "script-src 'nonce-a'";
						document.head.append(meta);
						try {
							eval('');
							log('eval allowed');
						} catch (error) {
							log(error.name);
						}
					</script>
					<!--flush-->
					<script>
						log('without a nonce');
					</script>
					<script nonce="a">
						log('with the nonce');
					</script>
				</body>
			</html>`,
			expected: ['EvalError', 'with the nonce'],
		},
		{
			id: 'csp-sandbox-without-scripts',
			title: 'No script runs on a page whose policy has the sandbox directive without allow-scripts',
			spec: `${CSP}#directive-sandbox`,
			headers: { 'content-security-policy': 'sandbox allow-same-origin' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('inline');
					</script>
					<script src="a.js"></script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');` },
			expected: [],
		},
		{
			id: 'csp-sandbox-allow-scripts',
			title: 'With "sandbox allow-scripts" scripts run, but in an opaque origin',
			spec: `${CSP}#directive-sandbox`,
			headers: { 'content-security-policy': 'sandbox allow-scripts' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('opaque origin:', self.origin === 'null');
					</script>
				</body>
			</html>`,
			expected: ['opaque origin: true'],
		},

		// Nonces and hashes

		{
			id: 'csp-nonce',
			title: 'With a nonce policy only the scripts that have the nonce run',
			spec: `${HTML}scripting.html#script-processing-csp`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						log('inline');
					</script>
					<script nonce="a" src="external.js"></script>
					<script>
						log('inline without a nonce');
					</script>
					<script nonce="b">
						log('inline with another nonce');
					</script>
					<script src="external-without-nonce.js"></script>
					<script nonce="a" type="module">
						log('inline module');
					</script>
					<script nonce="a" type="module" src="module.js"></script>
				</body>
			</html>`,
			files: {
				'external.js': `log('external');`,
				'external-without-nonce.js': `log('external without a nonce');`,
				'module.js': `log('external module');`,
			},
			expected: ['inline', 'external', 'inline module', 'external module'],
		},
		{
			id: 'csp-nonce-hidden',
			title:
				'If the policy comes from a header, the nonce attribute reads as empty, and only the property has the nonce',
			spec: `${HTML}urls-and-fetching.html#nonce-attributes`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a" id="script">
						const script = document.getElementById('script');
						log('attribute:', JSON.stringify(script.getAttribute('nonce')));
						log('property:', JSON.stringify(script.nonce));
					</script>
				</body>
			</html>`,
			expected: ['attribute: ""', 'property: "a"'],
		},
		{
			id: 'csp-nonce-not-hidden-with-meta',
			title: 'If the policy comes from a <meta> element, the nonce attribute keeps its value',
			spec: `${HTML}urls-and-fetching.html#nonce-attributes`,
			html: `<!doctype html>
			<html>
				<head>
					<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-a'" />
				</head>
				<body>
					<script nonce="a" id="script">
						const script = document.getElementById('script');
						log('attribute:', JSON.stringify(script.getAttribute('nonce')));
						log('property:', JSON.stringify(script.nonce));
					</script>
				</body>
			</html>`,
			expected: ['attribute: "a"', 'property: "a"'],
		},
		{
			id: 'csp-nonce-passed-on',
			title: 'A script can pass its nonce on to the scripts it creates, as a property or as an attribute',
			spec: `${HTML}urls-and-fetching.html#nonce-attributes`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						const { nonce } = document.currentScript;

						const withProperty = document.createElement('script');
						withProperty.nonce = nonce;
						withProperty.textContent = "log('nonce property');";
						document.head.append(withProperty);

						const withAttribute = document.createElement('script');
						withAttribute.setAttribute('nonce', nonce);
						withAttribute.textContent = "log('nonce attribute');";
						document.head.append(withAttribute);

						const withoutNonce = document.createElement('script');
						withoutNonce.textContent = "log('no nonce');";
						document.head.append(withoutNonce);
					</script>
				</body>
			</html>`,
			expected: ['nonce property', 'nonce attribute'],
		},
		{
			id: 'csp-nonce-dangling-markup',
			title: 'A nonce is ignored if an attribute of the script contains "<script"',
			spec: `${CSP}#is-element-nonceable`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a" data-x="<script">
						log('attribute value with <script');
					</script>
					<script nonce="a">
						log('end');
					</script>
				</body>
			</html>`,
			expected: ['end'],
		},
		{
			id: 'csp-nonce-duplicate-attribute',
			title: 'A nonce is ignored if the start tag of the script has a duplicate attribute',
			spec: `${CSP}#is-element-nonceable`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a" data-x="1" data-x="2">
						log('duplicate attribute');
					</script>
					<script nonce="a">
						log('end');
					</script>
				</body>
			</html>`,
			expected: ['end'],
		},
		{
			id: 'csp-hash-inline',
			title: 'An inline script runs if the policy has the hash of its exact text',
			spec: `${CSP}#match-element-to-source-list`,
			...csp(`script-src '${sha256(hashedClassic)}'`),
			html: `<!doctype html>
			<html>
				<body>
					<script>${hashedClassic}</script>
					<script>${hashedClassic} </script>
					<!-- the text of this script arrives in two parts -->
					<script>${hashedClassic.replace('the hash', 'the <!--flush-->hash')}</script>
				</body>
			</html>`,
			expected: ['ran: the hash matches ✓', 'ran: the hash matches ✓'],
		},
		{
			id: 'csp-hash-import-map',
			title: 'An import map applies if the policy has the hash of its text',
			spec: `${HTML}scripting.html#script-processing-csp`,
			...csp(`script-src 'self' '${sha256(hashedImportMap)}'`),
			html: `<!doctype html>
			<html>
				<head>
					<script type="importmap">${hashedImportMap}</script>
				</head>
				<body>
					<script type="module" src="main.js"></script>
				</body>
			</html>`,
			files: { 'main.js': `import 'dependency';\nlog('main.js');`, 'dependency.js': `log('dependency.js');` },
			expected: ['dependency.js', 'main.js'],
		},
		{
			id: 'csp-hash-inline-module',
			title: 'Inline modules whose hashes are in the policy run once, in document order, before DOMContentLoaded',
			spec: `${CSP}#match-element-to-source-list`,
			...csp(`script-src 'self' '${sha256(hashedModule1)}' '${sha256(hashedModule2)}'`),
			html: `<!doctype html>
			<html>
				<body>
					<script src="listeners.js"></script>
					<script type="module">${hashedModule1}</script>
					<script type="module">${hashedModule2}</script>
				</body>
			</html>`,
			files: {
				'listeners.js': `document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));`,
				'slow.js': { body: `log('slow.js');`, delay: 150 },
			},
			expected: ['slow.js', 'first module', 'second module', 'DOMContentLoaded'],
		},
		{
			id: 'csp-hash-inline-module-no-report',
			title: 'An inline module whose hash is in the policy causes no violation report',
			spec: `${CSP}#match-element-to-source-list`,
			...csp(`script-src 'self' '${sha256(hashedModule2)}'; report-uri report`),
			html: `<!doctype html>
			<html>
				<body>
					<script type="module">${hashedModule2}</script>
					<script type="module" src="count-reports.js"></script>
				</body>
			</html>`,
			files: {
				'count-reports.js': `setTimeout(async () => log('reports:', await (await fetch('report-count')).text()), 400);`,
				...reportEndpoint(),
			},
			settle: 1500,
			expected: ['second module', 'reports: 0'],
		},
		{
			id: 'csp-hash-external',
			title: 'An external script runs if the policy has the hash that is in its integrity attribute',
			spec: `${CSP}#external-hash`,
			...csp(`script-src '${sha256(integrityScript)}' 'nonce-a'`),
			html: `<!doctype html>
			<html>
				<body>
					<script src="a.js" integrity="${sha256(integrityScript)}"></script>
					<script src="a.js"></script>
					<script nonce="a">
						log('end');
					</script>
				</body>
			</html>`,
			files: { 'a.js': integrityScript },
			expected: ['a.js ran', 'end'],
		},

		// Reports

		{
			id: 'csp-report-only-inline-module',
			title: 'An inline module that violates a report-only policy runs, and only once',
			spec: `${CSP}#header-content-security-policy-report-only`,
			...policy({ 'content-security-policy-report-only': "script-src 'self'" }),
			html: `<!doctype html>
			<html>
				<body>
					<script type="module">
						log('module');
					</script>
					<script>
						log('classic');
					</script>
				</body>
			</html>`,
			expected: ['classic', 'module'],
		},
		{
			id: 'csp-violation-event',
			title:
				'A blocked script fires securitypolicyviolation, at the element if it is inline, otherwise at the document',
			spec: `${CSP}#report-violation`,
			...csp("script-src 'nonce-a'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						document.addEventListener('securitypolicyviolation', (event) => {
							const target = event.target === document ? 'document' : event.target.id;
							log(event.blockedURI.split('/').pop(), event.effectiveDirective, event.disposition, target);
						});
					</script>
					<script id="blocked-inline">
						log('inline');
					</script>
					<!--flush-->
					<script src="a.js"></script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');` },
			expected: ['inline script-src-elem enforce blocked-inline', 'a.js script-src-elem enforce document'],
		},
		{
			id: 'csp-violation-event-report-only',
			title: 'A script that violates a report-only policy runs, and fires securitypolicyviolation',
			spec: `${CSP}#report-violation`,
			...policy({ 'content-security-policy-report-only': "script-src 'nonce-a'" }),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						document.addEventListener('securitypolicyviolation', (event) => {
							log(event.blockedURI, event.effectiveDirective, event.disposition, event.target.id);
						});
					</script>
					<script id="reported">
						log('ran');
					</script>
				</body>
			</html>`,
			expected: ['ran', 'inline script-src-elem report reported'],
		},

		// strict-dynamic

		{
			id: 'csp-strict-dynamic-parser-inserted',
			title: "'strict-dynamic' blocks scripts in the HTML that have no nonce or hash",
			spec: `${CSP}#strict-dynamic-usage`,
			...csp("script-src 'nonce-a' 'strict-dynamic'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('inline');
					</script>
					<script src="external.js"></script>
					<script type="module" src="module.js"></script>
					<script nonce="a">
						log('with the nonce');
					</script>
				</body>
			</html>`,
			files: { 'external.js': `log('external');`, 'module.js': `log('module');` },
			expected: ['with the nonce'],
		},
		{
			id: 'csp-strict-dynamic-created-by-script',
			title: "'strict-dynamic' allows scripts that a trusted script creates, even with a wrong nonce",
			spec: `${CSP}#strict-dynamic-usage`,
			...csp("script-src 'nonce-a' 'strict-dynamic'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						const inline = document.createElement('script');
						inline.textContent = "log('inline');";
						document.head.append(inline);

						const external = document.createElement('script');
						external.src = 'external.js';
						external.nonce = 'wrong';
						external.onload = () => {
							const module = document.createElement('script');
							module.type = 'module';
							module.src = 'module.js';
							document.head.append(module);
						};
						document.head.append(external);
					</script>
				</body>
			</html>`,
			files: { 'external.js': `log('external');`, 'module.js': `log('module');` },
			expected: ['inline', 'external', 'module'],
		},
		{
			id: 'csp-strict-dynamic-document-write',
			title: "'strict-dynamic' blocks scripts written by document.write, because the parser inserts them",
			spec: `${CSP}#strict-dynamic-usage`,
			...csp("script-src 'nonce-a' 'strict-dynamic'"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						document.write('<script src="without-nonce.js"><\\/script>');
						document.write('<script src="with-nonce.js" nonce="a"><\\/script>');
					</script>
					<script nonce="a">
						log('next script');
					</script>
				</body>
			</html>`,
			files: { 'without-nonce.js': `log('without a nonce');`, 'with-nonce.js': `log('with the nonce');` },
			expected: ['with the nonce', 'next script'],
		},

		// eval, WebAssembly and workers

		{
			id: 'csp-eval-blocked',
			title: "Without 'unsafe-eval' eval and Function throw EvalError, and a string timer doesn't start",
			spec: `${CSP}#can-compile-strings`,
			...csp("script-src 'unsafe-inline'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const attempt = (name, compile) => {
							try {
								compile();
								log(name, 'allowed');
							} catch (error) {
								log(name, error.name, error instanceof EvalError);
							}
						};
						attempt('eval', () => eval('1'));
						attempt('indirect eval', () => (0, eval)('1'));
						attempt('Function', () => new Function('1'));
						log('setTimeout', setTimeout("log('string timer')", 0));
					</script>
				</body>
			</html>`,
			expected: ['eval EvalError true', 'indirect eval EvalError true', 'Function EvalError true', 'setTimeout 0'],
		},
		{
			id: 'csp-eval-report-only',
			title: "A report-only policy without 'unsafe-eval' reports eval, but doesn't block it",
			spec: `${CSP}#can-compile-strings`,
			...policy({ 'content-security-policy-report-only': "script-src 'unsafe-inline'" }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						document.addEventListener('securitypolicyviolation', (event) => {
							log('violation', event.blockedURI, event.disposition);
						});
						eval("log('eval ran')");
					</script>
				</body>
			</html>`,
			expected: ['eval ran', 'violation eval report'],
			// WebKit checks eval only against policies that are enforced
			native: { webkit: ['eval ran'] },
		},
		{
			id: 'csp-wasm-unsafe-eval',
			title: "'wasm-unsafe-eval' allows WebAssembly compilation, but not eval",
			spec: `${CSP}#can-compile-wasm-bytes`,
			...csp("script-src 'unsafe-inline' 'wasm-unsafe-eval'"),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const emptyModule = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
						log(new WebAssembly.Module(emptyModule));
						try {
							eval('1');
							log('eval allowed');
						} catch (error) {
							log(error.name);
						}
					</script>
				</body>
			</html>`,
			expected: ['[object WebAssembly.Module]', 'EvalError'],
		},
		{
			id: 'csp-wasm-blocked',
			title: "Without 'wasm-unsafe-eval' or 'unsafe-eval' compiling WebAssembly fails with a CompileError",
			spec: `${CSP}#can-compile-wasm-bytes`,
			...csp("script-src 'unsafe-inline'"),
			html: `<!doctype html>
			<html>
				<body>
					<script type="module">
						const emptyModule = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
						try {
							new WebAssembly.Module(emptyModule);
							log('new Module allowed');
						} catch (error) {
							log('new Module', error.name);
						}
						await WebAssembly.instantiate(emptyModule).then(
							() => log('instantiate allowed'),
							(error) => log('instantiate', error.name),
						);
						await WebAssembly.compileStreaming(fetch('empty.wasm')).then(
							() => log('compileStreaming allowed'),
							(error) => log('compileStreaming', error.name),
						);
					</script>
				</body>
			</html>`,
			files: { 'empty.wasm': { body: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) } },
			expected: ['new Module CompileError', 'instantiate CompileError', 'compileStreaming CompileError'],
		},
		{
			id: 'csp-blob-worker-inherits-policy',
			title: "A blob: worker inherits the page's policy, a worker from the network has its own",
			spec: `${HTML}browsers.html#initialize-worker-policy-container`,
			...csp("script-src 'unsafe-inline'; worker-src 'self' blob:"),
			html: `<!doctype html>
			<html>
				<body>
					<script type="module">
						const run = (url) =>
							new Promise((resolve) => {
								const worker = new Worker(url);
								worker.onmessage = ({ data }) => resolve(data);
								worker.onerror = () => resolve('error');
							});
						const source = await (await fetch('worker.js')).text();
						log('blob:', await run(URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))));
						log('network:', await run('worker.js'));
					</script>
				</body>
			</html>`,
			files: {
				'worker.js': `
					try {
						eval('1');
						postMessage('eval allowed');
					} catch (error) {
						postMessage(error.name);
					}
				`,
			},
			expected: ['blob: EvalError', 'network: eval allowed'],
		},

		// Preloads under a policy

		{
			id: 'csp-early-download-with-nonce',
			title:
				'Downloading later scripts early, while a script blocks the parser, causes no violation if they have the nonce',
			spec: `${CSP}#script-pre-request`,
			...csp("script-src 'nonce-a'; report-uri report"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a" src="slow.js"></script>
					<script nonce="a" src="b.js"></script>
					<script nonce="a">
						setTimeout(async () => log('reports:', await (await fetch('report-count')).text()), 400);
					</script>
				</body>
			</html>`,
			files: {
				'slow.js': { body: `log('slow.js');`, delay: 200 },
				'b.js': `log('b.js');`,
				...reportEndpoint(),
			},
			settle: 1500,
			expected: ['slow.js', 'b.js', 'reports: 0'],
		},
		{
			id: 'csp-preload-without-nonce',
			title: 'A script preload without the nonce is blocked, and reported',
			spec: `${CSP}#script-pre-request`,
			...csp("script-src 'nonce-a'; report-uri report"),
			html: `<!doctype html>
			<html>
				<body>
					<script nonce="a">
						const preload = (nonce) => {
							const link = document.createElement('link');
							link.rel = 'preload';
							link.as = 'script';
							link.href = 'a.js?nonce=' + nonce;
							link.nonce = nonce;
							link.onload = () => log('load event, nonce:', nonce);
							link.onerror = () => log('error event, nonce:', nonce);
							document.head.append(link);
						};
						preload('');
						setTimeout(() => preload('a'), 200);
						setTimeout(async () => log('reports:', await (await fetch('report-count')).text()), 500);
					</script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js ran');`, ...reportEndpoint() },
			settle: 1500,
			expected: ['error event, nonce: ', 'load event, nonce: a', 'reports: 1'],
			// Firefox blocks the preload, but doesn't report it
			native: { firefox: ['error event, nonce: ', 'load event, nonce: a', 'reports: 0'] },
		},

		// Trusted Types

		{
			id: 'trusted-types-inline-scripts-in-html',
			title: 'If Trusted Types are required, the inline scripts and import maps of the HTML still work',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<head>
					<script type="importmap">
						{ "imports": { "dependency": "./dependency.js" } }
					</script>
				</head>
				<body>
					<script>
						log('inline');
					</script>
					<script type="module" src="main.js"></script>
				</body>
			</html>`,
			files: { 'main.js': `import 'dependency';\nlog('main.js');`, 'dependency.js': `log('dependency.js');` },
			expected: ['inline', 'dependency.js', 'main.js'],
		},
		{
			id: 'trusted-types-inline-module-in-html',
			title: 'If Trusted Types are required, inline modules, defer scripts and DOMContentLoaded still work',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="listeners.js"></script>
					<script type="module">
						log('module');
					</script>
					<script defer src="defer.js"></script>
				</body>
			</html>`,
			files: {
				'listeners.js': `document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));`,
				'defer.js': `log('defer.js');`,
			},
			expected: ['module', 'defer.js', 'DOMContentLoaded'],
		},
		{
			id: 'trusted-types-created-script-text',
			title: 'If Trusted Types are required, a created script runs if its text is a TrustedScript',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const policy = trustedTypes.createPolicy('p', { createScript: (text) => text });
					for (const property of ['text', 'textContent', 'innerText']) {
						const script = document.createElement('script');
						script[property] = policy.createScript("log('set with " + property + "')");
						document.body.append(script);
					}
				`,
			},
			expected: ['set with text', 'set with textContent', 'set with innerText'],
		},
		{
			id: 'trusted-types-created-script-url',
			title: 'If Trusted Types are required, a created script loads if its src is a TrustedScriptURL',
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const policy = trustedTypes.createPolicy('p', { createScriptURL: (url) => url });
					const script = document.createElement('script');
					script.src = policy.createScriptURL('a.js');
					document.body.append(script);
				`,
				'a.js': `log('a.js');`,
			},
			expected: ['a.js'],
		},
		{
			id: 'trusted-types-script-text-node',
			title: "If Trusted Types are required, a script whose text comes from a text node doesn't run",
			spec: `${TRUSTED_TYPES}#enforcement-in-scripts`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const script = document.createElement('script');
					script.append("log('text node')");
					document.body.append(script);
					log('end');
				`,
			},
			expected: ['end'],
		},
		{
			id: 'trusted-types-sinks',
			title: 'If Trusted Types are required, assigning a string to a sink that can run code throws a TypeError',
			spec: `${TRUSTED_TYPES}#get-trusted-type-compliant-string`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const attempt = (name, assign) => {
						try {
							assign();
							log(name, 'allowed');
						} catch (error) {
							log(name, error.name, error instanceof TypeError);
						}
					};
					attempt('innerHTML', () => (document.createElement('div').innerHTML = '<b>x</b>'));
					attempt('insertAdjacentHTML', () => document.body.insertAdjacentHTML('beforeend', '<b>x</b>'));
					attempt('script.text', () => (document.createElement('script').text = '1'));
					attempt('script.src', () => (document.createElement('script').src = 'a.js'));
					attempt('script src attribute', () => document.createElement('script').setAttribute('src', 'a.js'));
					attempt('iframe.srcdoc', () => (document.createElement('iframe').srcdoc = '<b>x</b>'));
				`,
			},
			expected: [
				'innerHTML TypeError true',
				'insertAdjacentHTML TypeError true',
				'script.text TypeError true',
				'script.src TypeError true',
				'script src attribute TypeError true',
				'iframe.srcdoc TypeError true',
			],
		},
		{
			id: 'trusted-types-default-policy',
			title: 'Strings that are assigned to a sink go through the default policy, which can change them',
			spec: `${TRUSTED_TYPES}#default-policy-hdr`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					trustedTypes.createPolicy('default', {
						createHTML: (html) => html + '!',
						createScript: (script) => script.replace('original', 'changed'),
					});
					const div = document.createElement('div');
					div.innerHTML = 'html';
					log(div.innerHTML);

					const script = document.createElement('script');
					script.append("log('original script')");
					document.body.append(script);
				`,
			},
			expected: ['html!', 'changed script'],
		},
		{
			id: 'trusted-types-default-policy-not-for-html',
			title: 'The default policy is not called for scripts in the HTML',
			spec: `${TRUSTED_TYPES}#default-policy-hdr`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="policy.js"></script>
					<script>
						log('classic');
					</script>
					<script type="module">
						log('module');
					</script>
				</body>
			</html>`,
			files: {
				'policy.js': `
					trustedTypes.createPolicy('default', {
						createScript(script) {
							log('default policy called');
							return script;
						},
					});
				`,
			},
			expected: ['classic', 'module'],
		},
		{
			id: 'trusted-types-policy-names',
			title: 'The trusted-types directive limits the names of policies, and by default a name can be used only once',
			spec: `${TRUSTED_TYPES}#trusted-types-csp-directive`,
			...csp('trusted-types listed'),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						for (const name of ['listed', 'listed', 'other']) {
							try {
								log(name, trustedTypes.createPolicy(name, {}).name === name);
							} catch (error) {
								log(name, error.name);
							}
						}
					</script>
				</body>
			</html>`,
			expected: ['listed true', 'listed TypeError', 'other TypeError'],
		},
		{
			id: 'trusted-types-value-of-another-realm',
			title: "A TrustedHTML object made in a same-origin iframe is accepted by the page's elements",
			spec: `${TRUSTED_TYPES}#get-trusted-type-compliant-string`,
			...csp("require-trusted-types-for 'script'"),
			html: `<!doctype html>
			<html>
				<body>
					<iframe></iframe>
					<div></div>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const frame = document.querySelector('iframe').contentWindow;
					const policy = frame.trustedTypes.createPolicy('p', { createHTML: (html) => html });
					const div = document.querySelector('div');
					div.innerHTML = policy.createHTML('<b>x</b>');
					log(div.innerHTML);
				`,
			},
			expected: ['<b>x</b>'],
		},
		{
			id: 'trusted-types-eval',
			title: 'If Trusted Types are required, eval and timers accept a TrustedScript, but not a string',
			spec: `${CSP}#can-compile-strings`,
			...csp("require-trusted-types-for 'script'; script-src 'self' 'unsafe-eval'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const policy = trustedTypes.createPolicy('p', { createScript: (script) => script });
					log('eval(TrustedScript)', eval(policy.createScript('1 + 1')));
					try {
						log('eval(string)', eval('1 + 1'));
					} catch (error) {
						log('eval(string)', error.name);
					}
					try {
						setTimeout("log('string timer ran')");
						log('setTimeout(string) allowed');
					} catch (error) {
						log('setTimeout(string)', error.name);
					}
					setTimeout(policy.createScript("log('TrustedScript timer ran')"));
				`,
			},
			expected: [
				'eval(TrustedScript) 2',
				'eval(string) EvalError',
				'setTimeout(string) TypeError',
				'TrustedScript timer ran',
			],
		},
		{
			id: 'trusted-types-eval-keyword',
			title: "'trusted-types-eval' allows eval only while Trusted Types are required",
			spec: `${CSP}#can-compile-strings`,
			...csp("require-trusted-types-for 'script'; script-src 'self' 'trusted-types-eval'"),
			html: `<!doctype html>
			<html>
				<body>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `
					const policy = trustedTypes.createPolicy('p', { createScript: (script) => script });
					for (const script of [policy.createScript('1 + 1'), '1 + 1']) {
						try {
							log(typeof script, eval(script));
						} catch (error) {
							log(typeof script, error.name);
						}
					}
				`,
			},
			expected: ['object 2', 'string EvalError'],
		},

		// Integrity

		{
			id: 'integrity-mismatch',
			title: "A script whose integrity doesn't match fires error instead of running, and the next script runs",
			spec: `${HTML}scripting.html#attr-script-integrity`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="match" src="a.js" integrity="${sha256(integrityScript)}"></script>
					<script id="mismatch" src="b.js" integrity="${sha256(integrityScript)}"></script>
					<script>
						log('next script');
					</script>
					<script id="module" type="module" src="b.js" integrity="${sha256(integrityScript)}"></script>
				</body>
			</html>`,
			files: { 'a.js': integrityScript, 'b.js': `log('b.js ran');` },
			expected: ['a.js ran', 'error event of mismatch', 'next script', 'error event of module'],
		},
		{
			id: 'integrity-cross-origin',
			title: 'A cross-origin script with integrity also needs the crossorigin attribute and CORS headers',
			spec: `${SRI}#cross-origin-data-leakage`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script
						id="no-cors"
						src="{{cross-origin}}/script-execution/integrity-cross-origin/a.js"
						integrity="${sha256(integrityScript)}"
					></script>
					<script
						id="cors"
						src="{{cross-origin}}/script-execution/integrity-cross-origin/a.js"
						integrity="${sha256(integrityScript)}"
						crossorigin
					></script>
				</body>
			</html>`,
			files: { 'a.js': { body: integrityScript, headers: { 'access-control-allow-origin': '*' } } },
			expected: ['error event of no-cors', 'a.js ran'],
		},
		{
			id: 'integrity-preload',
			title: 'A script reuses a preload that has the same integrity',
			spec: `${HTML}links.html#consume-a-preloaded-resource`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="preload" as="script" href="a.js" integrity="${sha256(integrityScript)}" />
				</head>
				<body>
					<script src="a.js" integrity="${sha256(integrityScript)}"></script>
					<script>
						setTimeout(() => log('requests:', document.cookie.split('a.js').length - 1), 300);
					</script>
				</body>
			</html>`,
			files: { 'a.js': counted('a.js', integrityScript) },
			settle: 1500,
			expected: ['a.js ran', 'requests: 1'],
		},
		{
			id: 'integrity-import-map',
			title: 'The integrity of an import map applies to module scripts and imports, but not to classic scripts',
			spec: `${HTML}webappapis.html#resolving-a-module-integrity-metadata`,
			html: `<!doctype html>
			<html>
				<head>
					<script type="importmap">
						{
							"integrity": {
								"./static.js": "${sha256('')}",
								"./dynamic.js": "${sha256('')}",
								"./classic.js": "${sha256('')}"
							}
						}
					</script>
				</head>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script src="classic.js"></script>
					<script id="module" type="module" src="static.js"></script>
					<script type="module">
						await import('./dynamic.js').catch((error) => log('import():', error.name));
					</script>
				</body>
			</html>`,
			files: {
				'classic.js': `log('classic.js');`,
				'static.js': `log('static.js');`,
				'dynamic.js': `log('dynamic.js');`,
			},
			expected: ['classic.js', 'error event of module', 'import(): TypeError'],
		},
		{
			id: 'integrity-policy',
			title: 'Integrity-Policy blocks scripts without integrity, but not those from blob: URLs',
			spec: `${SRI}#should-request-be-blocked-by-integrity-policy`,
			...policy({ 'integrity-policy': 'blocked-destinations=(script)' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="without-integrity" src="b.js"></script>
					<script src="a.js" integrity="${sha256(integrityScript)}" crossorigin></script>
					<script>
						const script = document.createElement('script');
						script.src = URL.createObjectURL(new Blob(["log('blob: script');"]));
						document.body.append(script);
					</script>
				</body>
			</html>`,
			files: { 'a.js': integrityScript, 'b.js': `log('b.js ran');` },
			expected: ['error event of without-integrity', 'a.js ran', 'blob: script'],
		},

		// Checks of the response

		{
			id: 'cors-required-for-modules',
			title: 'Cross-origin module scripts always need CORS headers, unlike classic scripts',
			spec: `${HTML}scripting.html#attr-script-crossorigin`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script src="{{cross-origin}}/script-execution/cors-required-for-modules/no-cors.js"></script>
					<script
						id="module"
						type="module"
						src="{{cross-origin}}/script-execution/cors-required-for-modules/no-cors.js"
					></script>
					<script
						type="module"
						src="{{cross-origin}}/script-execution/cors-required-for-modules/cors.js"
					></script>
				</body>
			</html>`,
			files: {
				'no-cors.js': `log('no-cors.js');`,
				'cors.js': ({ headers }) => ({
					body: `log('cors.js, Origin header sent:', ${headers.origin !== undefined});`,
					headers: { 'access-control-allow-origin': '*' },
				}),
			},
			expected: ['no-cors.js', 'error event of module', 'cors.js, Origin header sent: true'],
		},
		{
			id: 'mime-type-classic',
			title:
				'Classic scripts run with most wrong MIME types, but not with image/*, text/csv or X-Content-Type-Options: nosniff',
			spec: `${FETCH}#should-response-to-request-be-blocked-due-to-mime-type?`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="text" src="text.js"></script>
					<script id="image" src="image.js"></script>
					<script id="csv" src="csv.js"></script>
					<script id="nosniff" src="nosniff.js"></script>
				</body>
			</html>`,
			files: {
				'text.js': { body: `log('text.js');`, headers: { 'content-type': 'text/plain' } },
				'image.js': { body: `log('image.js');`, headers: { 'content-type': 'image/png' } },
				'csv.js': { body: `log('csv.js');`, headers: { 'content-type': 'text/csv' } },
				'nosniff.js': {
					body: `log('nosniff.js');`,
					headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' },
				},
			},
			expected: ['text.js', 'error event of image', 'error event of csv', 'error event of nosniff'],
		},
		{
			id: 'mime-type-module',
			title: 'A module script needs a JavaScript MIME type',
			spec: `${HTML}webappapis.html#fetch-a-single-module-script`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="text" type="module" src="text.js"></script>
					<script type="module" src="old-javascript-type.js"></script>
				</body>
			</html>`,
			files: {
				'text.js': { body: `log('text.js');`, headers: { 'content-type': 'text/plain' } },
				'old-javascript-type.js': {
					body: `log('application/x-javascript');`,
					headers: { 'content-type': 'application/x-javascript' },
				},
			},
			expected: ['error event of text', 'application/x-javascript'],
		},
		{
			id: 'referrer-policy-header',
			title:
				'Script requests follow the Referrer-Policy header of the page, unless they have a referrerpolicy attribute',
			spec: `${HTML}urls-and-fetching.html#referrer-policy-attributes`,
			...policy({ 'referrer-policy': 'no-referrer' }),
			html: `<!doctype html>
			<html>
				<body>
					<script src="referrer.js"></script>
					<script
						referrerpolicy="same-origin"
						src="referrer.js?2"
					></script>
				</body>
			</html>`,
			files: {
				'referrer.js': ({ headers: { referer } }) => ({
					body: `log('referrer:', '${referer ? new URL(String(referer)).pathname : 'none'}');`,
				}),
			},
			expected: ['referrer: none', 'referrer: /script-execution/referrer-policy-header/'],
		},

		// Isolation and permissions

		{
			id: 'coep-require-corp',
			title: 'With COEP: require-corp a cross-origin script needs a Cross-Origin-Resource-Policy header',
			spec: `${FETCH}#cross-origin-resource-policy-check`,
			...policy({ 'cross-origin-embedder-policy': 'require-corp' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="without-corp" src="{{cross-origin}}/script-execution/coep-require-corp/a.js"></script>
					<script id="with-corp" src="{{cross-origin}}/script-execution/coep-require-corp/b.js"></script>
				</body>
			</html>`,
			files: {
				'a.js': `log('a.js');`,
				'b.js': { body: `log('b.js');`, headers: { 'cross-origin-resource-policy': 'cross-origin' } },
			},
			expected: ['error event of without-corp', 'b.js'],
		},
		{
			id: 'coep-response-header',
			title: "The Cross-Origin-Embedder-Policy comes from the page's own response",
			spec: `${HTML}browsers.html#creating-a-policy-container-from-a-fetch-response`,
			headers: { 'cross-origin-embedder-policy': 'require-corp' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const logError = ({ target }) => target.matches('script') && log('error event of', target.id);
						document.addEventListener('error', logError, true);
					</script>
					<script id="without-corp" src="{{cross-origin}}/script-execution/coep-response-header/a.js"></script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');` },
			expected: ['error event of without-corp'],
		},
		{
			id: 'coep-credentialless',
			title: 'With COEP: credentialless a cross-origin script needs no Cross-Origin-Resource-Policy header',
			spec: `${FETCH}#cross-origin-resource-policy-check`,
			...policy({ 'cross-origin-embedder-policy': 'credentialless' }),
			html: `<!doctype html>
			<html>
				<body>
					<script src="{{cross-origin}}/script-execution/coep-credentialless/a.js"></script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js');` },
			expected: ['a.js'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'document-isolation-policy',
			title: 'Document-Isolation-Policy makes a page cross-origin isolated on its own',
			spec: 'https://wicg.github.io/document-isolation-policy/#dip-agent-clusters',
			...policy({ 'document-isolation-policy': 'isolate-and-require-corp' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						log('crossOriginIsolated:', crossOriginIsolated);
					</script>
				</body>
			</html>`,
			expected: ['crossOriginIsolated: true'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'permissions-policy-sync-xhr',
			title:
				'The Permissions-Policy header disables features for the scripts of the page, here synchronous XMLHttpRequest',
			spec: 'https://w3c.github.io/webappsec-permissions-policy/#permissions-policy-http-header-field',
			...policy({ 'permissions-policy': 'sync-xhr=()' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const request = new XMLHttpRequest();
						request.open('GET', 'a.txt', false);
						try {
							request.send();
							log(request.responseText);
						} catch (error) {
							log(error.name);
						}
					</script>
				</body>
			</html>`,
			files: { 'a.txt': 'allowed' },
			expected: ['NetworkError'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'document-policy-js-profiling',
			title: 'A script can create a Profiler if the page has Document-Policy: js-profiling',
			spec: 'https://wicg.github.io/js-self-profiling/#document-policy',
			...policy({ 'document-policy': 'js-profiling' }),
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const profiler = new Profiler({ sampleInterval: 10, maxBufferSize: 100 });
						log(profiler);
						profiler.stop();
					</script>
				</body>
			</html>`,
			expected: ['[object Profiler]'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'history-back-reload',
			title: "When the user goes back to a page that isn't in the back/forward cache, its scripts run again, once",
			spec: `${HTML}browsing-the-web.html#note-bfcache`,
			headers: { 'cache-control': 'no-store' },
			html: `<!doctype html>
			<html>
				<body>
					<a href="{{cross-origin}}/script-execution/history-back-reload/other.html">other page</a>
					<script>
						sessionStorage.visits = Number(sessionStorage.visits ?? 0) + 1;
						log('visit', sessionStorage.visits);
						if (sessionStorage.visits === '1') {
							// a navigation before the load event would replace the history entry
							setTimeout(() => document.querySelector('a').click(), 300);
						} else {
							log(location.pathname);
						}
					</script>
				</body>
			</html>`,
			files: {
				'other.html': `<!doctype html><script>onload = () => setTimeout(() => history.back(), 100);</script>`,
			},
			settle: 1000,
			expected: ['visit 2', '/script-execution/history-back-reload/'],
		},

		// Preload, prefetch and modulepreload

		{
			id: 'preload-script',
			title: 'A preload link downloads a script without running it, and the script element reuses the response',
			spec: `${HTML}links.html#link-type-preload`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="preload" as="script" href="a.js" />
				</head>
				<body>
					<script>
						document.querySelector('link').addEventListener('load', () => {
							log('load event of the link');
							const script = document.createElement('script');
							script.src = 'a.js';
							script.onload = () => log('requests:', document.cookie.split('a.js').length - 1);
							document.body.append(script);
						});
					</script>
				</body>
			</html>`,
			files: { 'a.js': counted('a.js', `log('a.js ran');`, { delay: 100 }) },
			expected: ['load event of the link', 'a.js ran', 'requests: 1'],
		},
		{
			id: 'preload-script-created-by-script',
			title: 'A preload link that a script creates fires load, or error if the download fails',
			spec: `${HTML}links.html#link-type-preload`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const preload = (href) =>
							new Promise((resolve) => {
								const link = document.createElement('link');
								link.rel = 'preload';
								link.as = 'script';
								link.href = href;
								link.onload = link.onerror = (event) => resolve(event.type);
								document.head.append(link);
							});
						(async () => {
							log('missing.js:', await preload('missing.js'));
							log('a.js:', await preload('a.js'));
							const script = document.createElement('script');
							script.src = 'a.js';
							script.onload = () => log('requests:', document.cookie.split('a.js').length - 1);
							document.body.append(script);
						})();
					</script>
				</body>
			</html>`,
			files: { 'a.js': counted('a.js', `log('a.js ran');`) },
			expected: ['missing.js: error', 'a.js: load', 'a.js ran', 'requests: 1'],
		},
		{
			id: 'preload-style',
			title: 'A stylesheet link reuses the response of a preload link',
			spec: `${HTML}links.html#consume-a-preloaded-resource`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="preload" as="style" href="a.css" />
				</head>
				<body>
					<script>
						document.querySelector('link').addEventListener('load', () => {
							const link = document.createElement('link');
							link.rel = 'stylesheet';
							link.href = 'a.css';
							link.onload = () => log('requests:', document.cookie.split('a.css').length - 1);
							document.head.append(link);
						});
					</script>
				</body>
			</html>`,
			files: { 'a.css': counted('a.css', 'b { color: red }', { delay: 100 }) },
			expected: ['requests: 1'],
		},
		{
			id: 'preload-image',
			title: 'An image reuses the response of a preload link',
			spec: `${HTML}links.html#consume-a-preloaded-resource`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="preload" as="image" href="a.svg" />
				</head>
				<body>
					<script>
						document.querySelector('link').addEventListener('load', () => {
							const image = document.createElement('img');
							image.src = 'a.svg';
							image.onload = () => log('requests:', document.cookie.split('a.svg').length - 1);
							document.body.append(image);
						});
					</script>
				</body>
			</html>`,
			files: {
				'a.svg': counted('a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />', { delay: 100 }),
			},
			expected: ['requests: 1'],
		},
		{
			id: 'preload-rel-tokens',
			title: 'The rel attribute of a preload link is a list of case-insensitive tokens',
			spec: `${HTML}links.html#link-type-preload`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="PRELOAD" as="script" href="a.js" />
					<link rel="preload something-else" as="script" href="b.js" />
				</head>
				<body>
					<script>
						const loadScript = (src) => {
							const script = document.createElement('script');
							script.src = src;
							document.body.append(script);
							return new Promise((resolve) => (script.onload = resolve));
						};
						setTimeout(async () => {
							await loadScript('a.js');
							log('requests for a.js:', document.cookie.split('a.js').length - 1);
							await loadScript('b.js');
							log('requests for b.js:', document.cookie.split('b.js').length - 1);
						}, 300);
					</script>
				</body>
			</html>`,
			files: {
				'a.js': counted('a.js', `log('a.js ran');`),
				'b.js': counted('b.js', `log('b.js ran');`),
			},
			settle: 1500,
			expected: ['a.js ran', 'requests for a.js: 1', 'b.js ran', 'requests for b.js: 1'],
		},
		{
			id: 'modulepreload-insertadjacenthtml',
			title: 'Unlike scripts, preload links in the HTML given to insertAdjacentHTML or innerHTML work',
			spec: `${HTML}links.html#link-type-modulepreload`,
			html: `<!doctype html>
			<html>
				<body>
					<div></div>
					<script>
						document.addEventListener('load', (event) => log('load event of', event.target.id), true);

						document.head.insertAdjacentHTML('beforeend', '<link id="link1" rel="modulepreload" href="a.js">');
						setTimeout(() => {
							document.querySelector('div').innerHTML = '<link id="link2" rel="modulepreload" href="b.js">';
						}, 150);

						setTimeout(async () => {
							await import('./a.js');
							await import('./b.js');
							log('requests for a.js:', document.cookie.split('a.js').length - 1);
							log('requests for b.js:', document.cookie.split('b.js').length - 1);
						}, 400);
					</script>
				</body>
			</html>`,
			files: {
				'a.js': counted('a.js', `log('a.js ran');`),
				'b.js': counted('b.js', `log('b.js ran');`),
			},
			settle: 1500,
			expected: [
				'load event of link1',
				'load event of link2',
				'a.js ran',
				'b.js ran',
				'requests for a.js: 1',
				'requests for b.js: 1',
			],
			native: {
				// Firefox doesn't process links that these methods insert
				firefox: ['a.js ran', 'b.js ran', 'requests for a.js: 1', 'requests for b.js: 1'],
			},
		},
		{
			id: 'preload-completed-after-insertion',
			title:
				'A link in the document starts a preload when a script completes its attributes, and again when href changes',
			spec: `${HTML}links.html#link-type-preload`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const link = document.createElement('link');
						document.head.append(link);
						link.onload = () => log('load event for', link.getAttribute('href'));
						link.as = 'script';
						link.href = 'a.js';
						link.rel = 'preload';
						setTimeout(() => (link.href = 'b.js'), 200);
						setTimeout(() => {
							const script = document.createElement('script');
							script.src = 'b.js';
							script.onload = () => log('requests for b.js:', document.cookie.split('b.js').length - 1);
							document.body.append(script);
						}, 400);
					</script>
				</body>
			</html>`,
			files: { 'a.js': `log('a.js ran');`, 'b.js': counted('b.js', `log('b.js ran');`) },
			settle: 1500,
			expected: ['load event for a.js', 'load event for b.js', 'b.js ran', 'requests for b.js: 1'],
		},
		{
			id: 'preload-rel-readable',
			title: 'Scripts can find preload links in the document by their rel',
			spec: `${HTML}semantics.html#attr-link-rel`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="preload" as="script" href="a.js" />
					<link rel="modulepreload" href="b.js" />
				</head>
				<body>
					<script>
						const logLinks = () => {
							log(document.querySelectorAll('link[rel=preload]').length, 'preload');
							log(document.querySelectorAll('link[rel=modulepreload]').length, 'modulepreload');
							log(Array.from(document.querySelectorAll('link'), (link) => link.rel));
						};
						logLinks();
						setTimeout(logLinks, 200);
					</script>
				</body>
			</html>`,
			files: { 'a.js': '', 'b.js': '' },
			expected: [
				'1 preload',
				'1 modulepreload',
				'preload,modulepreload',
				'1 preload',
				'1 modulepreload',
				'preload,modulepreload',
			],
		},
		{
			id: 'preload-onload-attribute',
			title: 'The onload and onerror attributes of a preload link run once, in the page, with the link as this',
			spec: `${HTML}semantics.html#default-fetch-and-process-the-linked-resource`,
			html: `<!doctype html>
			<html>
				<head>
					<script>
						var pageGlobal = true;
					</script>
					<link
						rel="preload"
						as="script"
						href="a.js"
						onload="log('onload', typeof pageGlobal, this === document.querySelector('link'))"
					/>
					<link
						rel="preload"
						as="script"
						href="missing.js"
						onerror="log('onerror', typeof pageGlobal, this === document.querySelectorAll('link')[1])"
					/>
				</head>
				<body></body>
			</html>`,
			files: { 'a.js': '', 'missing.js': { body: '', status: 404, delay: 200 } },
			settle: 500,
			expected: ['onload boolean true', 'onerror boolean true'],
		},
		{
			id: 'modulepreload-with-import-map',
			title:
				'A preloaded module and its dependencies are resolved with the import map before it, and run once when imported',
			spec: `${HTML}links.html#link-type-modulepreload`,
			html: `<!doctype html>
			<html>
				<head>
					<script type="importmap">
						{ "imports": { "dependency": "./dependency.js" } }
					</script>
					<link rel="modulepreload" href="a.js" />
				</head>
				<body>
					<script type="module">
						import { value } from './a.js';
						import 'dependency';
						log(value);
						setTimeout(() => {
							log('requests for a.js:', document.cookie.split('a.js').length - 1);
							log('requests for dependency.js:', document.cookie.split('dependency.js').length - 1);
						}, 300);
					</script>
				</body>
			</html>`,
			files: {
				'a.js': counted('a.js', `import 'dependency';\nlog('a.js ran');\nexport const value = 'imported';`),
				'dependency.js': counted('dependency.js', `log('dependency.js ran');`),
			},
			settle: 1500,
			expected: ['dependency.js ran', 'a.js ran', 'imported', 'requests for a.js: 1', 'requests for dependency.js: 1'],
		},
		{
			id: 'prefetch-script',
			title: 'A prefetch link downloads a script into the HTTP cache without running it',
			spec: `${HTML}links.html#link-type-prefetch`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="prefetch" href="a.js" />
				</head>
				<body>
					<script>
						document.querySelector('link').addEventListener('load', () => log('load event of the link'));
						setTimeout(() => {
							const script = document.createElement('script');
							script.src = 'a.js';
							script.onload = () => log('requests:', document.cookie.split('a.js').length - 1);
							document.body.append(script);
						}, 400);
					</script>
				</body>
			</html>`,
			files: {
				'a.js': counted('a.js', `log('a.js ran');`, { delay: 100, headers: { 'cache-control': 'max-age=60' } }),
			},
			settle: 1500,
			expected: ['load event of the link', 'a.js ran', 'requests: 1'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'prefetch-with-deferred-script',
			title: 'A prefetch goes on while the deferred scripts run and the page loads',
			spec: `${HTML}links.html#link-type-prefetch`,
			html: `<!doctype html>
			<html>
				<head>
					<link rel="prefetch" href="a.js" />
					<script defer src="deferred.js"></script>
				</head>
				<body>
					<script>
						for (const type of ['load', 'error']) document.querySelector('link').addEventListener(type, () => log(type + ' event of the link'));
					</script>
				</body>
			</html>`,
			files: { 'a.js': { body: `log('a.js ran');`, delay: 300 }, 'deferred.js': `log('deferred.js');` },
			settle: 800,
			expected: ['deferred.js', 'load event of the link'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'preload-link-header',
			title: 'A Link header of the page preloads a script before the HTML mentions it',
			spec: `${HTML}semantics.html#process-link-headers`,
			headers: { link: '<a.js>; rel=preload; as=script' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const requests = () => document.cookie.split('a.js').length - 1;
						setTimeout(() => {
							log('before the script element:', requests());
							const script = document.createElement('script');
							script.src = 'a.js';
							script.onload = () => log('in total:', requests());
							document.body.append(script);
						}, 300);
					</script>
				</body>
			</html>`,
			files: { 'a.js': counted('a.js', `log('a.js ran');`) },
			settle: 1500,
			expected: ['before the script element: 1', 'a.js ran', 'in total: 1'],
		},
		{
			id: 'modulepreload-link-header',
			title: 'A Link header of the page can preload a module, too',
			spec: `${HTML}semantics.html#process-link-headers`,
			headers: { link: '<a.js>; rel=modulepreload' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						const requests = () => document.cookie.split('a.js').length - 1;
						setTimeout(async () => {
							log('before the import:', requests());
							await import('./a.js');
							log('in total:', requests());
						}, 300);
					</script>
				</body>
			</html>`,
			files: { 'a.js': counted('a.js', `log('a.js ran');`) },
			settle: 1500,
			expected: ['before the import: 1', 'a.js ran', 'in total: 1'],
		},
		{
			id: 'speculative-script-downloads',
			title: 'While a script blocks the parser, browsers download the scripts after it, and run them in order',
			spec: `${HTML}parsing.html#speculative-html-parsing`,
			html: `<!doctype html>
			<html>
				<body>
					<script src="slow.js"></script>
					<script src="b.js"></script>
					<script type="module" src="module.js"></script>
					<script>
						setTimeout(() => {
							log('requests for b.js:', document.cookie.split('b.js').length - 1);
							log('requests for module.js:', document.cookie.split('module.js').length - 1);
						}, 300);
					</script>
				</body>
			</html>`,
			files: {
				'slow.js': {
					body: `
						log('slow.js ran');
						log('b.js downloaded:', document.cookie.includes('b.js'));
						log('module.js downloaded:', document.cookie.includes('module.js'));
					`,
					delay: 300,
				},
				'b.js': counted('b.js', `log('b.js ran');`),
				'module.js': counted('module.js', `log('module.js ran');`),
			},
			settle: 1500,
			expected: [
				'slow.js ran',
				'b.js downloaded: true',
				'module.js downloaded: true',
				'b.js ran',
				'module.js ran',
				'requests for b.js: 1',
				'requests for module.js: 1',
			],
		},

		{
			id: 'speculative-script-downloads-events',
			title: 'The early download of a script fires no events of its own',
			spec: `${HTML}parsing.html#speculative-html-parsing`,
			html: `<!doctype html>
			<html>
				<body>
					<script>
						for (const type of ['load', 'error']) {
							document.addEventListener(type, ({ target }) => log(type, 'event of', target.id || target.localName), true);
						}
					</script>
					<script id="slow" src="slow.js"></script>
					<script id="b" src="b.js"></script>
					<script id="missing" src="missing.js"></script>
				</body>
			</html>`,
			files: { 'slow.js': { body: '', delay: 200 }, 'b.js': '' },
			expected: ['load event of slow', 'load event of b', 'error event of missing'],
		},

		// Speculation rules

		{
			id: 'speculation-rules-shadow-link',
			title: 'Document rules also match links in shadow trees, and links that are added later',
			spec: `${HTML}speculative-loading.html#document-rule-predicate`,
			html: `<!doctype html>
			<html>
				<body>
					<script type="speculationrules">
						{ "prefetch": [{ "where": { "href_matches": "./next.html" }, "eagerness": "immediate" }] }
					</script>
					<div></div>
					<script>
						setTimeout(() => {
							log('before the link:', JSON.stringify(document.cookie));
							const root = document.querySelector('div').attachShadow({ mode: 'open' });
							root.innerHTML = '<a href="next.html">next</a><a href="other.html">other</a>';
						}, 200);
						setTimeout(() => log('after it:', JSON.stringify(document.cookie)), 700);
					</script>
				</body>
			</html>`,
			files: { 'next.html': prefetchedPage, 'other.html': prefetchedPage },
			settle: 1500,
			expected: ['before the link: ""', 'after it: "next.html=prefetch"'],
			native: speculationRulesSupport,
		},
		{
			id: 'speculation-rules-header',
			title: 'The Speculation-Rules header of the page loads rules from a file',
			spec: `${HTML}speculative-loading.html#the-speculation-rules-header`,
			headers: { 'speculation-rules': '"rules.json"' },
			html: `<!doctype html>
			<html>
				<body>
					<script>
						setTimeout(() => log(document.cookie), 500);
					</script>
				</body>
			</html>`,
			files: {
				'rules.json': {
					body: `{ "prefetch": [{ "urls": ["next.html"], "eagerness": "immediate" }] }`,
					headers: { 'content-type': 'application/speculationrules+json' },
				},
				'next.html': prefetchedPage,
			},
			settle: 1500,
			expected: ['next.html=prefetch'],
			native: speculationRulesSupport,
		},
		{
			id: 'speculation-rules-csp',
			title: "'inline-speculation-rules' in the policy allows inline speculation rules, but not inline scripts",
			spec: `${HTML}scripting.html#script-processing-csp`,
			...csp("script-src 'self' 'inline-speculation-rules'"),
			html: `<!doctype html>
			<html>
				<body>
					<script type="speculationrules">
						{ "prefetch": [{ "urls": ["next.html"], "eagerness": "immediate" }] }
					</script>
					<script>
						log('inline script');
					</script>
					<script src="main.js"></script>
				</body>
			</html>`,
			files: {
				'main.js': `setTimeout(() => log(document.cookie), 500);`,
				'next.html': prefetchedPage,
			},
			settle: 1500,
			expected: ['next.html=prefetch'],
			native: speculationRulesSupport,
		},
	],
	untested: [
		{
			id: 'csp-of-app-shell-not-inherited',
			title: 'The policy of the app shell is stricter than that of the fragment',
			spec: `${CSP}#security-inherit-csp`,
			reason: 'The pages of the matrix are the fragments. The app shell of the harness has no policy headers.',
			prediction:
				"Works, checked by hand in all three browsers: the document of the fragment's realm has a URL of its own, so it doesn't inherit the policy of the app shell.",
		},
		{
			id: 'csp-of-app-shell-frame-src',
			title: 'The policy of the app shell has a frame-src, child-src or default-src without its own origin',
			spec: `${CSP}#directive-frame-src`,
			reason: 'The pages of the matrix are the fragments. The app shell of the harness has no policy headers.',
			prediction:
				"Doesn't work: the browser blocks the iframe of the fragment's realm. Checked by hand in all three browsers.",
		},
		{
			id: 'policy-changed-by-deployment',
			title: 'The policy headers change from one deployment to the next',
			spec: `${HTML}browsers.html#creating-a-policy-container-from-a-fetch-response`,
			reason: 'It takes two page loads with different headers, and the headers of a case are fixed.',
			prediction:
				"Differs: the document of the fragment's realm is cached separately from the HTML, so new HTML can run under the old policy.",
		},
		{
			id: 'csp-nonce-per-response',
			title: 'The nonce in the header and in the HTML is a new one for each response',
			spec: `${CSP}#security-nonces`,
			reason: 'The headers of a case are fixed. csp-response-header covers the cause.',
			prediction:
				"Doesn't work: `fragmentRealmHeaders` are fixed when the fragment is registered. With a nonce policy there, no script runs; without one, the policy isn't enforced.",
		},
		{
			id: 'csp-upgrade-insecure-requests',
			title: 'upgrade-insecure-requests loads http: scripts over https:',
			spec: 'https://w3c.github.io/webappsec-upgrade-insecure-requests/#upgrade-request',
			reason: 'It needs a server with https.',
			prediction: 'Works if the directive is in `fragmentRealmHeaders`. It is ignored if only the page has it.',
		},
		{
			id: 'mixed-content-script',
			title: 'An http: script on an https: page is blocked, and fires error',
			spec: 'https://w3c.github.io/webappsec-mixed-content/#should-block-fetch',
			reason: 'It needs a server with https.',
			prediction: "Works: the document of the fragment's realm makes the request, so the same check applies.",
		},
		{
			id: 'trusted-types-required-by-app-shell-streaming',
			title: 'The app shell requires Trusted Types, and the HTML of the fragment is fetched',
			spec: `${TRUSTED_TYPES}#require-trusted-types-for-csp-directive`,
			reason: 'The pages of the matrix are the fragments. The app shell of the harness has no policy headers.',
			prediction:
				"Works, checked by hand in all three browsers: the library parses the stream in the fragment's realm, where the policy doesn't apply.",
		},
		{
			id: 'trusted-types-required-by-app-shell-sinks',
			title: 'The app shell requires Trusted Types, and the scripts of the fragment assign strings to sinks',
			spec: `${TRUSTED_TYPES}#does-sink-require-trusted-types`,
			reason: 'The pages of the matrix are the fragments. The app shell of the harness has no policy headers.',
			prediction:
				"Differs: assigning a string to `script.text` or `innerHTML` throws, because the elements of a fragment belong to the app shell's document. Scripts in the HTML and `document.write()` work.",
		},
		{
			id: 'coep-of-app-shell',
			title: 'The app shell has Cross-Origin-Embedder-Policy: require-corp or credentialless',
			spec: `${HTML}browsers.html#check-a-navigation-response's-adherence-to-its-embedder-policy`,
			reason: 'The pages of the matrix are the fragments. The app shell of the harness has no policy headers.',
			prediction:
				"Doesn't work, unless `fragmentRealmHeaders` has a compatible Cross-Origin-Embedder-Policy. Checked by hand in all three browsers.",
		},
		{
			id: 'document-isolation-policy-of-app-shell',
			title: 'The app shell has a Document-Isolation-Policy, and the fragment has none',
			spec: 'https://wicg.github.io/document-isolation-policy/#dip-agent-clusters',
			reason:
				'The app shell of the harness has no policy headers. document-isolation-policy covers the opposite combination.',
			prediction: "Doesn't work: documents with different isolation can't access each other.",
		},
		{
			id: 'sandboxed-app-shell',
			title: 'The app shell is in an iframe with sandbox="allow-scripts"',
			spec: `${HTML}browsers.html#sandboxed-scripts-browsing-context-flag`,
			reason: 'The pages of the matrix are the fragments, and the app shell of the harness is the top-level page.',
			prediction:
				"Doesn't work: the app shell and the document of the fragment's realm get different opaque origins. It works if `allow-same-origin` is added.",
		},
		{
			id: 'back-forward-cache',
			title: 'Restoring a page from the back/forward cache runs no scripts again',
			spec: `${HTML}browsing-the-web.html#note-bfcache`,
			reason: 'Playwright turns the back/forward cache off.',
			prediction: "Works: the iframe of the fragment's realm is frozen and restored together with the page.",
		},
		{
			id: 'early-hints',
			title: 'The Link headers of a 103 Early Hints response preload scripts before the page arrives',
			spec: `${HTML}semantics.html#early-hints`,
			reason: 'Browsers support it only over HTTP/2, which needs https.',
			prediction: 'Differs: the hints are lost, so scripts start later, but they run in the same order.',
		},
		{
			id: 'script-fetchpriority',
			title: 'fetchpriority changes the priority of a script request',
			spec: `${HTML}scripting.html#attr-script-fetchpriority`,
			reason: "It's only a hint to the browser, which a page can't observe over HTTP/1.1.",
			prediction: 'Works: the attribute is copied.',
		},
		{
			id: 'prerendered-page',
			title: 'Scripts run while the page is prerendered, and prerenderingchange fires when the user opens it',
			spec: 'https://wicg.github.io/nav-speculation/prerendering.html#dom-document-prerendering',
			reason: "Playwright can't observe a prerendered page, and only Chromium-based browsers prerender.",
			prediction: 'Works: same-origin iframes are prerendered together with the page.',
		},
	],
};
