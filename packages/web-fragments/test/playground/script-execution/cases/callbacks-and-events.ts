import type { CaseGroup } from '../types';

const HTML = 'https://html.spec.whatwg.org/multipage/';
const DOM = 'https://dom.spec.whatwg.org/';

const PIXEL = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>`;

export const callbacksAndEvents: CaseGroup = {
	group: 'Callbacks, custom elements and window events',
	cases: [
		// Event handler IDL attributes, and listeners on window and document
		{
			id: 'window-onerror-arguments',
			title: 'window.onerror gets five arguments for an uncaught error: message, source, line, column and the error',
			spec: `${HTML}webappapis.html#the-event-handler-processing-algorithm`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const error = new Error('oops');
			window.onerror = function (...args) {
				log(args.length, args.map((arg) => typeof arg).join());
				log(args[0].includes('oops'), args[4] === error, this === window);
			};
			setTimeout(() => {
				throw error;
			});
		</script>
	</body>
</html>`,
			expected: ['5 string,string,number,number,object', 'true true true'],
		},
		{
			id: 'window-onerror-return-true',
			title: 'Returning true from window.onerror marks the error as handled',
			spec: `${HTML}webappapis.html#the-event-handler-processing-algorithm`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			let errorEvent;
			window.onerror = () => {
				errorEvent = window.event;
				return true;
			};
			setTimeout(() => {
				throw new Error('oops');
			});
			setTimeout(() => log(errorEvent?.type, errorEvent?.defaultPrevented), 50);
		</script>
	</body>
</html>`,
			expected: ['error true'],
		},
		{
			id: 'window-onerror-errors-in-callbacks',
			title: 'Errors thrown in listeners, observers, microtasks, animation frames and timers reach window.onerror',
			spec: `${HTML}webappapis.html#report-an-exception`,
			html: `<!doctype html>
<html>
	<body>
		<button>button</button>
		<script>
			window.onerror = (message, source, line, column, error) => {
				log(error.message);
				return true;
			};
			const failIn = (name) => () => {
				throw new Error(name);
			};
			const button = document.querySelector('button');

			button.addEventListener('click', failIn('event listener'));
			button.click();

			new MutationObserver(failIn('mutation observer')).observe(button, { attributes: true });
			button.title = 'changed';

			queueMicrotask(failIn('microtask'));
			requestAnimationFrame(failIn('animation frame'));
			setTimeout(failIn('timer'));
		</script>
	</body>
</html>`,
			expected: ['event listener', 'mutation observer', 'microtask', ['animation frame', 'timer']],
		},
		{
			id: 'window-onerror-errors-in-window-and-document-listeners',
			title: 'Errors thrown in listeners and on... handlers of window and document reach window.onerror',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<button>button</button>
		<script>
			window.onerror = (message, source, line, column, error) => {
				log(error.message);
				return true;
			};
			const failIn = (name) => () => {
				throw new Error(name);
			};

			window.addEventListener('click', failIn('capturing listener of window'), true);
			document.addEventListener('click', failIn('listener of document'));
			document.onclick = failIn('document.onclick');
			window.addEventListener('click', failIn('listener of window'));
			window.addEventListener('click', failIn('listener of window with once'), { once: true });
			window.addEventListener('click', { handleEvent: failIn('listener object of window') });
			window.onclick = failIn('window.onclick');
			document.querySelector('button').click();
			log('after the click');

			window.addEventListener('resize', failIn('resize listener of window'));
			window.dispatchEvent(new Event('resize'));
			log('after the resize');

			window.addEventListener('load', failIn('load listener of window'));
		</script>
	</body>
</html>`,
			expected: [
				'capturing listener of window',
				'listener of document',
				'document.onclick',
				'listener of window',
				'listener of window with once',
				'listener object of window',
				'window.onclick',
				'after the click',
				'resize listener of window',
				'after the resize',
				'load listener of window',
			],
		},
		{
			id: 'window-onerror-errors-in-message-listeners',
			title: 'Errors thrown in message listeners of window and in window.onmessage reach window.onerror',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onerror = (message, source, line, column, error) => {
				log(error.message);
				return true;
			};
			const failIn = (name) => () => {
				throw new Error(name);
			};
			window.addEventListener('message', failIn('message listener'));
			window.addEventListener('message', failIn('message listener with once'), { once: true });
			window.onmessage = failIn('window.onmessage');
			window.postMessage('message', '*');
		</script>
	</body>
</html>`,
			expected: ['message listener', 'message listener with once', 'window.onmessage'],
		},
		{
			id: 'window-error-listener-and-onerror-order',
			title: 'window.onerror and error listeners on window run for the same error, in the order they were added',
			spec: `${HTML}webappapis.html#report-an-exception`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('error', (event) => log('first listener', event.error.message));
			window.onerror = (message, source, line, column, error) => log('onerror', error.message);
			window.addEventListener('error', (event) => log('second listener', event.error.message));
			setTimeout(() => {
				throw new Error('oops');
			});
		</script>
	</body>
</html>`,
			expected: ['first listener oops', 'onerror oops', 'second listener oops'],
		},
		{
			id: 'window-error-event-dispatched-on-element',
			title: 'An error event that a script dispatches on an element bubbles to the listeners of window',
			spec: `${DOM}#concept-event-dispatch`,
			html: `<!doctype html>
<html>
	<body>
		<p id="p"></p>
		<script>
			window.addEventListener('error', (event) => log('listener', event.target.localName || event.target.tagName, event.bubbles));
			document.getElementById('p').dispatchEvent(new Event('error', { bubbles: true }));
			document.getElementById('p').dispatchEvent(new Event('error'));
			log('end');
		</script>
	</body>
</html>`,
			expected: ['listener p true', 'end'],
		},
		{
			id: 'window-error-listener-once',
			title:
				'An error listener of window with once: true runs once, for an event from an element or for an uncaught error',
			spec: `${DOM}#dom-addeventlisteneroptions-once`,
			html: `<!doctype html>
<html>
	<body>
		<p id="p"></p>
		<script>
			window.addEventListener('error', (event) => log('once', event.target.localName || 'window'), { once: true });
			window.addEventListener('error', (event) => {
				log('every time', event.target.localName || 'window');
				event.preventDefault();
			});
			document.getElementById('p').dispatchEvent(new Event('error', { bubbles: true }));
			setTimeout(() => {
				throw new Error('later');
			});
		</script>
	</body>
</html>`,
			expected: ['once p', 'every time p', 'every time window'],
		},
		{
			id: 'window-document-when',
			title: 'when() of window and document gives an Observable of the events that reach them from elements',
			spec: 'https://wicg.github.io/observable/#event-target-integration',
			html: `<!doctype html>
<html>
	<body>
		<button id="button">button</button>
		<script>
			document.when('click').subscribe((event) => log('document', event.target.id, event.currentTarget === document));
			window.when('click').subscribe((event) => log('window', event.target.id, event.currentTarget === window));
			window.when('click', { capture: true }).subscribe(() => log('window, capturing'));
			const controller = new AbortController();
			document.when('click').subscribe(() => log('BAD: unsubscribed'), { signal: controller.signal });
			controller.abort();
			document.getElementById('button').click();
		</script>
	</body>
</html>`,
			expected: ['window, capturing', 'document button true', 'window button true'],
			native: { firefox: 'unsupported', webkit: 'unsupported' },
		},
		{
			id: 'window-onunhandledrejection',
			title: 'window.onunhandledrejection runs for a rejected promise that nothing handles',
			spec: `${HTML}webappapis.html#notify-about-rejected-promises`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onunhandledrejection = (event) => log(event.type, event.reason.message);
			Promise.reject(new Error('oops'));
			Promise.reject(new Error('handled in time')).catch(() => {});
		</script>
	</body>
</html>`,
			expected: ['unhandledrejection oops'],
		},
		{
			id: 'window-rejectionhandled-listener',
			title: 'A promise that is handled after unhandledrejection fires rejectionhandled at listeners on window',
			spec: `${HTML}webappapis.html#unhandled-promise-rejections`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const promise = Promise.reject(new Error('oops'));
			window.addEventListener('unhandledrejection', (event) => {
				log(event.type, event.promise === promise);
				setTimeout(() => promise.catch(() => log('caught')));
			});
			window.addEventListener('rejectionhandled', (event) => log(event.type, event.promise === promise));
		</script>
	</body>
</html>`,
			expected: ['unhandledrejection true', 'caught', 'rejectionhandled true'],
		},
		{
			id: 'window-hashchange-listener',
			title: 'Changing location.hash fires hashchange at listeners on window',
			spec: `${HTML}webappapis.html#handler-window-onhashchange`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('hashchange', (event) => log(event.type, new URL(event.newURL).hash, location.hash));
			window.addEventListener('load', () => {
				location.hash = 'section';
				log('hash set');
			});
		</script>
	</body>
</html>`,
			expected: ['hash set', 'hashchange #section #section'],
		},
		{
			id: 'window-onhashchange',
			title: 'Changing location.hash runs window.onhashchange',
			spec: `${HTML}webappapis.html#handler-window-onhashchange`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onhashchange = (event) => log(event.type, new URL(event.newURL).hash, location.hash);
			window.addEventListener('load', () => {
				location.hash = 'section';
				log('hash set');
			});
		</script>
	</body>
</html>`,
			expected: ['hash set', 'hashchange #section #section'],
		},
		{
			id: 'document-and-window-onclick',
			title: 'A click bubbles from the element to document.onclick, and then to window.onclick',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			html: `<!doctype html>
<html>
	<body>
		<button>button</button>
		<script>
			const button = document.querySelector('button');
			button.onclick = () => log('button');
			document.onclick = function (event) {
				log('document', this === document, event.target === button);
			};
			window.onclick = function (event) {
				log('window', this === window, event.target === button);
			};
			button.click();
		</script>
	</body>
</html>`,
			expected: ['button', 'document true true', 'window true true'],
		},
		{
			id: 'document-and-window-onkeydown',
			title: 'A keydown event bubbles from an input to document.onkeydown, and then to window.onkeydown',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			html: `<!doctype html>
<html>
	<body>
		<input />
		<script>
			document.onkeydown = (event) => log('document', event.key);
			window.onkeydown = (event) => log('window', event.key);
			document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
		</script>
	</body>
</html>`,
			expected: ['document k', 'window k'],
		},
		{
			id: 'document-and-window-onscroll',
			title: 'Scrolling the page runs document.onscroll, and then window.onscroll',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			html: `<!doctype html>
<html>
	<body>
		<div style="height: 5000px">tall</div>
		<p>below</p>
		<script>
			document.onscroll = () => {
				document.onscroll = null;
				log('document');
			};
			window.onscroll = () => {
				window.onscroll = null;
				log('window');
			};
			window.addEventListener('load', () => document.querySelector('p').scrollIntoView());
		</script>
	</body>
</html>`,
			expected: ['document', 'window'],
		},
		{
			id: 'window-onresize-document-onvisibilitychange',
			title: 'window.onresize and document.onvisibilitychange run for events dispatched at the window and the document',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onresize = (event) => log(event.type, event.currentTarget === window);
			document.onvisibilitychange = (event) => log(event.type, event.currentTarget === document);
			window.dispatchEvent(new Event('resize'));
			document.dispatchEvent(new Event('visibilitychange'));
		</script>
	</body>
</html>`,
			expected: ['resize true', 'visibilitychange true'],
		},
		{
			id: 'window-handler-order-among-listeners',
			title: 'An on... handler of window keeps the place among the listeners at which it was first set',
			spec: `${HTML}webappapis.html#event-handler-idl-attributes`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('click', () => log('first listener'));
			window.onclick = () => log('replaced handler');
			window.addEventListener('click', () => log('second listener'));
			window.onclick = () => log('handler');
			document.body.click();
		</script>
	</body>
</html>`,
			expected: ['first listener', 'handler', 'second listener'],
		},
		{
			id: 'document-onreadystatechange',
			title: 'document.onreadystatechange runs before DOMContentLoaded, and before the load event of the window',
			spec: `${HTML}webappapis.html#handler-onreadystatechange`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			document.onreadystatechange = () => log(document.readyState);
			document.addEventListener('DOMContentLoaded', () => log('DOMContentLoaded'));
			window.addEventListener('load', () => log('load'));
		</script>
	</body>
</html>`,
			expected: ['interactive', 'DOMContentLoaded', 'complete', 'load'],
		},
		{
			id: 'element-onclick-idl',
			title: 'element.onclick runs with the element as this, for parsed and for created elements',
			spec: `${HTML}webappapis.html#event-handler-idl-attributes`,
			html: `<!doctype html>
<html>
	<body>
		<button>parsed</button>
		<script>
			const parsed = document.querySelector('button');
			const created = document.createElement('button');
			document.body.append(created);

			function handler(event) {
				log(this === parsed, this === created, event.type, arguments.length);
			}
			parsed.onclick = handler;
			created.onclick = handler;
			parsed.click();
			created.click();
		</script>
	</body>
</html>`,
			expected: ['true false click 1', 'false true click 1'],
		},
		{
			id: 'image-and-script-onload-idl',
			title: 'img.onload and script.onload run with the element as this',
			spec: `${HTML}webappapis.html#event-handler-idl-attributes`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const img = new Image();
			img.onload = function (event) {
				log('img', this === img, event.type);

				const script = document.createElement('script');
				script.onload = function (event) {
					log('script', this === script, event.type);
				};
				script.src = 'script.js';
				document.body.append(script);
			};
			img.src = 'image.svg';
		</script>
	</body>
</html>`,
			files: { 'image.svg': PIXEL, 'script.js': `log('script.js');` },
			expected: ['img true load', 'script.js', 'script true load'],
		},
		{
			id: 'window-event-global',
			title: 'window.event is the current event while a listener or handler runs, and undefined afterwards',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<button>button</button>
		<script>
			function legacyCode(name) {
				log(name, typeof event, window.event?.type);
			}
			const button = document.querySelector('button');
			button.onclick = () => legacyCode('handler');
			button.addEventListener('click', () => legacyCode('listener'));
			button.click();
			legacyCode('afterwards');
		</script>
	</body>
</html>`,
			expected: ['handler object click', 'listener object click', 'afterwards undefined undefined'],
		},
		{
			id: 'window-listener-object-this',
			title: 'handleEvent() of a listener object on window or document is called with the object as this',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			class Widget {
				handleEvent(event) {
					log(event.type, this instanceof Widget);
				}
			}
			window.addEventListener('window-event', new Widget());
			document.addEventListener('document-event', new Widget());
			window.dispatchEvent(new Event('window-event'));
			document.dispatchEvent(new Event('document-event'));
		</script>
	</body>
</html>`,
			expected: ['window-event true', 'document-event true'],
		},
		{
			id: 'window-listener-object-late-handleevent',
			title: 'handleEvent of a listener object is looked up again for each event',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const listener = {};
			window.addEventListener('ping', listener);
			listener.handleEvent = () => log('first');
			window.dispatchEvent(new Event('ping'));
			listener.handleEvent = () => log('second');
			window.dispatchEvent(new Event('ping'));
		</script>
	</body>
</html>`,
			expected: ['first', 'second'],
		},
		{
			id: 'same-listener-on-window-and-document',
			title: 'A function that listens on both document and window gets the target of each registration as this',
			spec: `${DOM}#concept-event-listener-inner-invoke`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			function listener(event) {
				const name = this === window ? 'window' : this === document ? 'document' : 'other';
				log(name, event.currentTarget === this);
			}
			window.addEventListener('ping', listener);
			document.addEventListener('ping', listener);
			document.dispatchEvent(new Event('ping', { bubbles: true }));

			document.removeEventListener('ping', listener);
			log('removed from document');
			document.dispatchEvent(new Event('ping', { bubbles: true }));
		</script>
	</body>
</html>`,
			expected: ['document true', 'window true', 'removed from document', 'window true'],
		},
		{
			id: 'window-listener-added-twice',
			title:
				'A listener that is added twice to window or document for the same event and phase is registered once, with the options of the first call',
			spec: `${DOM}#add-an-event-listener`,
			html: `<!doctype html>
<html>
	<body>
		<button>button</button>
		<script>
			const button = document.querySelector('button');
			const ping = () => button.dispatchEvent(new Event('ping', { bubbles: true }));

			const onceFirst = () => log('once first');
			window.addEventListener('ping', onceFirst, { once: true });
			window.addEventListener('ping', onceFirst);

			const plainFirst = () => log('plain first');
			document.addEventListener('ping', plainFirst);
			document.addEventListener('ping', plainFirst, { once: true });

			// the other phase is another registration
			const bothPhases = (event) => log(event.eventPhase === Event.CAPTURING_PHASE ? 'capturing, once' : 'bubbling');
			window.addEventListener('ping', bothPhases, { capture: true, once: true });
			window.addEventListener('ping', bothPhases);

			// a listener that its signal removed can be added again
			const controller = new AbortController();
			const addedAgain = () => log('added again');
			document.addEventListener('ping', addedAgain, { once: true, signal: controller.signal });
			controller.abort();
			document.addEventListener('ping', addedAgain);

			ping();
			log('second event');
			ping();

			// and so can a listener with once that ran
			window.addEventListener('ping', onceFirst);
			log('third event');
			ping();
		</script>
	</body>
</html>`,
			expected: [
				'capturing, once',
				'plain first',
				'added again',
				'once first',
				'bubbling',
				'second event',
				'plain first',
				'added again',
				'bubbling',
				'third event',
				'plain first',
				'added again',
				'bubbling',
				'once first',
			],
		},
		{
			id: 'inline-script-error-location',
			title: "Errors in inline scripts report the page's URL and the line in the HTML file",
			spec: `${HTML}webappapis.html#extract-error`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onerror = (message, source, line) => log(source === location.href, line);
		</script>
		<script>
			// line 8
			throw new Error('on line 9');
		</script>
	</body>
</html>`,
			expected: ['true 9'],
		},
		{
			id: 'inline-script-syntax-error-location',
			title: "Syntax errors in inline scripts report the page's URL and the line in the HTML file",
			spec: `${HTML}webappapis.html#extract-error`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onerror = (message, source, line, column, error) => {
				log(error instanceof SyntaxError, source === location.href, line);
			};
		</script>
		<script>
			// line 10
			const 1 = 'on line 11';
		</script>
	</body>
</html>`,
			expected: ['true true 11'],
		},
		{
			id: 'inline-script-error-stack',
			title: "The stack of an error in an inline script has the page's URL and the line in the HTML file",
			spec: `${HTML}webappapis.html#extract-error`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const { stack } = new Error('on line 5');
			const frames = stack.split('\\n').filter((line) => /:\\d+:\\d+/.test(line));
			log(frames.length, frames[0].includes(location.href + ':5:'));
		</script>
	</body>
</html>`,
			expected: ['1 true'],
		},

		// Tasks and microtasks
		{
			id: 'mutation-observer-microtask',
			title: 'A MutationObserver gets a batch of records in one microtask, in order with promise callbacks',
			spec: `${DOM}#notify-mutation-observers`,
			html: `<!doctype html>
<html>
	<body>
		<p>text</p>
		<script>
			const p = document.querySelector('p');
			const observer = new MutationObserver(function (records) {
				log('observer', records.length, this === observer);
			});
			observer.observe(p, { attributes: true });

			Promise.resolve().then(() => log('promise before'));
			p.id = 'id';
			p.title = 'title';
			Promise.resolve().then(() => log('promise after'));
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'promise before', 'observer 2 true', 'promise after'],
		},
		{
			id: 'animation-frame-callbacks',
			title: 'Animation frame callbacks run in order with a timestamp, each followed by its microtasks',
			spec: `${HTML}imagebitmap-and-animations.html#run-the-animation-frame-callbacks`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			let firstTimestamp;
			requestAnimationFrame(function (timestamp) {
				firstTimestamp = timestamp;
				log('first', typeof timestamp);
				queueMicrotask(() => log('microtask'));
			});
			requestAnimationFrame((timestamp) => log('second', timestamp === firstTimestamp));
			cancelAnimationFrame(requestAnimationFrame(() => log('cancelled')));
		</script>
	</body>
</html>`,
			expected: ['first number', 'microtask', 'second true'],
		},
		{
			id: 'animation-frame-timestamp',
			title:
				'The timestamp of an animation frame is on the clock of performance.now(), so it is never negative or in the future',
			spec: `${HTML}imagebitmap-and-animations.html#run-the-animation-frame-callbacks`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			requestAnimationFrame((timestamp) => {
				const now = performance.now();
				// 2 ms for the reduced precision of the clocks
				log(timestamp >= 0, timestamp <= now + 2);
			});
		</script>
	</body>
</html>`,
			expected: ['true true'],
		},
		{
			id: 'idle-callback',
			title: 'requestIdleCallback() callbacks run when the browser is idle, with a deadline',
			spec: 'https://www.w3.org/TR/requestidlecallback/#dfn-invoke-idle-callbacks-algorithm',
			html: `<!doctype html>
<html>
	<body>
		<script>
			requestIdleCallback((deadline) => log('idle', typeof deadline.timeRemaining(), deadline.didTimeout));
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'idle number false'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'microtasks-fifo-order',
			title: 'Microtasks, promise callbacks and async functions run in the order they were queued, before any timer',
			spec: `${HTML}webappapis.html#perform-a-microtask-checkpoint`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			setTimeout(() => log('timer'));
			queueMicrotask(() => {
				log('microtask');
				queueMicrotask(() => log('nested microtask'));
			});
			Promise.resolve().then(() => log('promise'));
			(async () => {
				log('async function');
				await null;
				log('after await');
			})();
			log('script');
		</script>
	</body>
</html>`,
			expected: ['async function', 'script', 'microtask', 'promise', 'after await', 'nested microtask', 'timer'],
		},
		{
			id: 'window-postmessage-listener',
			title: 'window.postMessage() to the page itself runs message listeners in a later task',
			spec: `${HTML}web-messaging.html#dom-window-postmessage`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('message', (event) => {
				log(event.data, event.source === window, event.origin === location.origin);
			});
			window.postMessage('message', '*');
			queueMicrotask(() => log('microtask'));
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'microtask', 'message true true'],
		},
		{
			id: 'window-postmessage-onmessage',
			title: 'window.postMessage() to the page itself runs window.onmessage in a later task',
			spec: `${HTML}web-messaging.html#dom-window-postmessage`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onmessage = (event) => {
				log(event.data, event.source === window, event.origin === location.origin);
			};
			window.postMessage('message', '*');
			queueMicrotask(() => log('microtask'));
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'microtask', 'message true true'],
		},
		{
			id: 'window-postmessage-listener-added-twice',
			title:
				'A message listener that is added twice, with and without once, is registered once, as the first call says',
			spec: `${DOM}#add-an-event-listener`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const onceFirst = ({ data }) => log('once first', data);
			window.addEventListener('message', onceFirst, { once: true });
			window.addEventListener('message', onceFirst);

			const plainFirst = ({ data }) => log('plain first', data);
			window.addEventListener('message', plainFirst);
			window.addEventListener('message', plainFirst, { once: true });

			window.postMessage('first message', '*');
			window.postMessage('second message', '*');
		</script>
	</body>
</html>`,
			expected: ['once first first message', 'plain first first message', 'plain first second message'],
		},
		{
			id: 'message-channel',
			title: 'A MessagePort delivers messages in tasks once onmessage is set, or once start() is called',
			spec: `${HTML}web-messaging.html#dom-messageport-postmessage`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const first = new MessageChannel();
			first.port1.onmessage = (event) => {
				log('onmessage', event.data);
				if (event.data === 2) second.port1.start();
			};
			first.port2.postMessage(1);
			first.port2.postMessage(2);

			const second = new MessageChannel();
			second.port1.addEventListener('message', (event) => log('listener', event.data));
			second.port2.postMessage(3);

			queueMicrotask(() => log('microtask'));
		</script>
	</body>
</html>`,
			expected: ['microtask', 'onmessage 1', 'onmessage 2', 'listener 3'],
		},
		{
			id: 'scheduler-post-task',
			title: 'scheduler.postTask() runs tasks by priority, and in order within a priority',
			spec: 'https://wicg.github.io/scheduling-apis/#dom-scheduler-posttask',
			html: `<!doctype html>
<html>
	<body>
		<script>
			scheduler.postTask(() => log('background'), { priority: 'background' });
			scheduler.postTask(() => log('user-visible 1'));
			scheduler.postTask(() => log('user-visible 2'));
			scheduler.postTask(() => log('user-blocking'), { priority: 'user-blocking' });
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'user-blocking', 'user-visible 1', 'user-visible 2', 'background'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'scheduler-yield',
			title: 'A task that awaits scheduler.yield() continues before other tasks of its priority',
			spec: 'https://wicg.github.io/scheduling-apis/#dom-scheduler-yield',
			html: `<!doctype html>
<html>
	<body>
		<script>
			scheduler.postTask(async () => {
				log('first task');
				await scheduler.yield();
				log('first task continues');
			});
			scheduler.postTask(() => log('second task'));
		</script>
	</body>
</html>`,
			expected: ['first task', 'first task continues', 'second task'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'finalization-registry',
			title: 'A FinalizationRegistry callback runs in a task of its own after its object is collected',
			spec: `${HTML}webappapis.html#hostenqueuefinalizationregistrycleanupjob`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			let collected = false;
			const registry = new FinalizationRegistry((name) => {
				if (!collected) log('collected', name);
				collected = true;
			});
			(function register() {
				for (let i = 0; i < 100; i++) registry.register({}, 'object');
			})();

			// allocates memory until the browser collects garbage
			(function allocate(round) {
				if (collected || round === 1000) return;
				for (let i = 0; i < 20; i++) new Array(100_000).fill({});
				setTimeout(() => allocate(round + 1), 5);
			})(0);
		</script>
	</body>
</html>`,
			expected: ['collected object'],
			// Firefox takes up to 4 seconds to collect garbage
			maxDelay: 10_000,
		},
		{
			id: 'atomics-waitasync',
			title: 'Atomics.waitAsync() settles its promise in a task when it is notified or times out',
			spec: 'https://tc39.es/ecma262/multipage/structured-data.html#sec-atomics.waitasync',
			html: `<!doctype html>
<html>
	<body>
		<script>
			const memory = new WebAssembly.Memory({ shared: true, initial: 1, maximum: 1 });
			const values = new Int32Array(memory.buffer);

			Atomics.waitAsync(values, 0, 0).value.then((result) => log('notified:', result));
			Atomics.waitAsync(values, 1, 0, 100).value.then((result) => log('with a timeout:', result));
			Atomics.notify(values, 0);
			log('script');
		</script>
	</body>
</html>`,
			expected: ['script', 'notified: ok', 'with a timeout: timed-out'],
		},

		// Custom elements
		{
			id: 'custom-element-create-element',
			title: 'createElement() runs the constructor, and insertion runs connectedCallback but not adoptedCallback',
			spec: `${HTML}custom-elements.html#custom-element-reactions`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			customElements.define(
				'created-element',
				class extends HTMLElement {
					static observedAttributes = ['name'];
					constructor() {
						super();
						log('constructor');
					}
					connectedCallback() {
						log('connected');
					}
					disconnectedCallback() {
						log('disconnected');
					}
					adoptedCallback() {
						log('adopted');
					}
					attributeChangedCallback(name, oldValue, newValue) {
						log('attribute', name, oldValue, newValue);
					}
				},
			);
			const element = document.createElement('created-element');
			log('created');
			element.setAttribute('name', 'a');
			document.body.append(element);
			log('inserted');
			element.setAttribute('name', 'b');
			element.remove();
			log('removed');
		</script>
	</body>
</html>`,
			expected: [
				'constructor',
				'created',
				'attribute name null a',
				'connected',
				'inserted',
				'attribute name a b',
				'disconnected',
				'removed',
			],
		},
		{
			id: 'custom-element-new',
			title: 'new MyElement() creates an element of the page, and insertion does not run adoptedCallback',
			spec: `${HTML}dom.html#html-element-constructors`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			class MyElement extends HTMLElement {
				constructor() {
					super();
					log('constructor', this.localName, this.ownerDocument === document);
				}
				connectedCallback() {
					log('connected');
				}
				adoptedCallback() {
					log('adopted');
				}
			}
			customElements.define('new-element', MyElement);
			document.body.append(new MyElement());
			log('inserted');
		</script>
	</body>
</html>`,
			expected: ['constructor new-element true', 'connected', 'inserted'],
		},
		{
			id: 'custom-element-upgraded-by-define',
			title: 'customElements.define() upgrades the elements that are already in the page, in document order',
			spec: `${HTML}custom-elements.html#dom-customelementregistry-define`,
			html: `<!doctype html>
<html>
	<body>
		<upgraded-element id="a"><upgraded-element id="b"></upgraded-element></upgraded-element>
		<upgraded-element id="c"></upgraded-element>
		<script>
			customElements.whenDefined('upgraded-element').then(() => log('whenDefined'));
			customElements.define(
				'upgraded-element',
				class extends HTMLElement {
					constructor() {
						super();
						log('constructor', this.id);
					}
					connectedCallback() {
						log('connected', this.id);
					}
				},
			);
			log('defined');
		</script>
	</body>
</html>`,
			expected: [
				'constructor a',
				'connected a',
				'constructor b',
				'connected b',
				'constructor c',
				'connected c',
				'defined',
				'whenDefined',
			],
		},
		{
			id: 'custom-element-constructed-by-parser',
			title: 'The parser constructs and connects a defined element before it parses the children',
			spec: `${HTML}custom-elements.html#look-up-a-custom-element-definition`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			customElements.define(
				'parsed-element',
				class extends HTMLElement {
					constructor() {
						super();
						log('constructor', this.attributes.length);
					}
					connectedCallback() {
						log('connected', this.id, this.childNodes.length);
					}
				},
			);
		</script>
	</head>
	<body>
		<parsed-element id="a">child</parsed-element>
		<script>
			log('children', document.querySelector('parsed-element').childNodes.length);
		</script>
	</body>
</html>`,
			expected: ['constructor 0', 'connected a 0', 'children 1'],
		},
		{
			id: 'custom-element-sees-page-so-far',
			title: 'The constructor of a parsed custom element sees the elements before it, and its callbacks the attributes',
			spec: `${HTML}parsing.html#create-an-element-for-the-token`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			customElements.define(
				'price-tag',
				class extends HTMLElement {
					static observedAttributes = ['value'];
					constructor() {
						super();
						log('constructor', document.getElementById('before')?.textContent, document.getElementById('after'));
					}
					attributeChangedCallback() {
						log('value', this.getAttribute('value') + this.getAttribute('currency'));
					}
				},
			);
		</script>
	</head>
	<body>
		<p id="before">1</p>
		<price-tag value="5" currency="$"></price-tag>
		<svg><price-tag></price-tag></svg>
		<p id="after">2</p>
	</body>
</html>`,
			expected: ['constructor 1 null', 'value 5$'],
		},
		{
			id: 'custom-element-innerhtml',
			title: 'innerHTML creates custom elements that are defined already, with their children',
			spec: `${HTML}custom-elements.html#concept-try-upgrade`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			customElements.define(
				'inner-element',
				class extends HTMLElement {
					constructor() {
						super();
						log('constructor');
					}
					connectedCallback() {
						log('connected', this.id, this.childNodes.length);
					}
				},
			);
			document.querySelector('div').innerHTML = '<inner-element id="a">child</inner-element>';
			log('innerHTML set');
		</script>
	</body>
</html>`,
			expected: ['constructor', 'connected a 1', 'innerHTML set'],
		},
		{
			id: 'custom-element-clonenode',
			title: 'cloneNode() constructs a copy of a custom element, which is connected when it is inserted',
			spec: `${DOM}#concept-node-clone`,
			html: `<!doctype html>
<html>
	<body>
		<cloned-element></cloned-element>
		<script>
			customElements.define(
				'cloned-element',
				class extends HTMLElement {
					constructor() {
						super();
						log('constructor');
					}
					connectedCallback() {
						log('connected');
					}
				},
			);
			log('defined');
			const clone = document.querySelector('cloned-element').cloneNode(true);
			log('cloned');
			document.body.append(clone);
		</script>
	</body>
</html>`,
			expected: ['constructor', 'connected', 'defined', 'constructor', 'cloned', 'connected'],
		},
		{
			id: 'custom-element-callback-error',
			title: 'An error thrown in a custom element callback is reported at window.onerror, and the insertion goes on',
			spec: `${HTML}custom-elements.html#custom-element-reactions`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.onerror = (message, source, line, column, error) => {
				log('onerror', error.message);
				return true;
			};
			customElements.define(
				'throwing-element',
				class extends HTMLElement {
					connectedCallback() {
						throw new Error('oops');
					}
				},
			);
			const element = document.createElement('throwing-element');
			document.body.append(element);
			log('inserted', element.isConnected);
		</script>
	</body>
</html>`,
			expected: ['onerror oops', 'inserted true'],
		},
		{
			id: 'custom-element-form-callbacks',
			title: 'Form-associated custom elements get callbacks when their form, disabled state or value is reset',
			spec: `${HTML}custom-elements.html#concept-custom-element-definition-lifecycle-callbacks`,
			html: `<!doctype html>
<html>
	<body>
		<form>
			<fieldset></fieldset>
		</form>
		<script>
			customElements.define(
				'form-element',
				class extends HTMLElement {
					static formAssociated = true;
					connectedCallback() {
						log('connected');
					}
					formAssociatedCallback(form) {
						log('form', form?.localName);
					}
					formDisabledCallback(disabled) {
						log('disabled', disabled);
					}
					formResetCallback() {
						log('reset');
					}
				},
			);
			const form = document.querySelector('form');
			const fieldset = document.querySelector('fieldset');
			const element = document.createElement('form-element');
			fieldset.append(element);
			fieldset.disabled = true;
			form.reset();
			log('form was reset');
			element.remove();
		</script>
	</body>
</html>`,
			// the specification doesn't say which callback comes first on removal: WebKit differs from the others
			expected: [
				'connected',
				'form form',
				'disabled true',
				'reset',
				'form was reset',
				['form undefined', 'disabled false'],
			],
		},
		{
			id: 'custom-element-connected-move',
			title: 'moveBefore() runs connectedMoveCallback instead of disconnectedCallback and connectedCallback',
			spec: `${DOM}#dom-parentnode-movebefore`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			customElements.define(
				'moved-element',
				class extends HTMLElement {
					connectedCallback() {
						log('connected');
					}
					disconnectedCallback() {
						log('disconnected');
					}
					connectedMoveCallback() {
						log('moved', this.parentNode.localName);
					}
				},
			);
			const element = document.createElement('moved-element');
			document.body.append(element);
			document.querySelector('div').moveBefore(element, null);
			log('done');
		</script>
	</body>
</html>`,
			expected: ['connected', 'moved div', 'done'],
			native: { webkit: 'unsupported' },
		},
		{
			id: 'custom-element-adopted',
			title: 'adoptedCallback runs when an element moves to another document',
			spec: `${HTML}custom-elements.html#custom-element-reactions`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			customElements.define(
				'adopted-element',
				class extends HTMLElement {
					connectedCallback() {
						log('connected');
					}
					disconnectedCallback() {
						log('disconnected');
					}
					adoptedCallback(oldDocument, newDocument) {
						log('adopted', oldDocument === document, newDocument === otherDocument);
					}
				},
			);
			const otherDocument = document.implementation.createHTMLDocument();
			const element = document.createElement('adopted-element');
			document.body.append(element);
			log('moving');
			otherDocument.body.append(element);
		</script>
	</body>
</html>`,
			expected: ['connected', 'moving', 'disconnected', 'adopted true true', 'connected'],
		},
		{
			id: 'scoped-registry-innerhtml',
			title: 'innerHTML of a shadow root with a scoped registry uses the definitions of that registry',
			spec: `${HTML}custom-elements.html#scoped-custom-element-registries`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			const registry = new CustomElementRegistry();
			registry.define(
				'scoped-element',
				class extends HTMLElement {
					constructor() {
						super();
						log('constructor');
					}
					connectedCallback() {
						log('connected');
					}
				},
			);
			const shadowRoot = document
				.querySelector('div')
				.attachShadow({ mode: 'open', customElementRegistry: registry });
			shadowRoot.innerHTML = '<scoped-element></scoped-element>';
			log('innerHTML set', customElements.get('scoped-element'));
		</script>
	</body>
</html>`,
			expected: ['constructor', 'connected', 'innerHTML set undefined'],
			native: { 'webkit on linux': 'unsupported' },
		},
		{
			id: 'scoped-registry-createelement-importnode',
			title: 'createElement() and importNode() take the scoped registry that defines the new elements',
			spec: `${HTML}custom-elements.html#scoped-custom-element-registries`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const registry = new CustomElementRegistry();
			registry.define(
				'scoped-element',
				class extends HTMLElement {
					connectedCallback() {
						log('connected', this.id);
					}
				},
			);
			const created = document.createElement('scoped-element', { customElementRegistry: registry });
			created.id = 'created';
			document.body.append(created);

			const template = document.createElement('template');
			template.innerHTML = '<scoped-element id="imported"></scoped-element>';
			document.body.append(document.importNode(template.content, { customElementRegistry: registry }));
			log('done');
		</script>
	</body>
</html>`,
			expected: ['connected created', 'connected imported', 'done'],
			native: { 'webkit on linux': 'unsupported' },
		},
		{
			id: 'scoped-registry-declarative-initialize',
			title: 'registry.initialize() upgrades a declarative shadow root that waits for a scoped registry',
			spec: `${HTML}custom-elements.html#scoped-custom-element-registries`,
			html: `<!doctype html>
<html>
	<body>
		<div>
			<template shadowrootmode="open" shadowrootcustomelementregistry>
				<scoped-element></scoped-element>
			</template>
		</div>
		<script>
			const registry = new CustomElementRegistry();
			registry.define(
				'scoped-element',
				class extends HTMLElement {
					connectedCallback() {
						log('connected');
					}
				},
			);
			const { shadowRoot } = document.querySelector('div');
			log('registry', shadowRoot.customElementRegistry);
			registry.initialize(shadowRoot);
			log('initialized', shadowRoot.customElementRegistry === registry);
		</script>
	</body>
</html>`,
			expected: ['registry null', 'connected', 'initialized true'],
			native: { 'webkit on linux': 'unsupported' },
		},
		{
			id: 'scoped-registry-callback-inserts-script',
			title: "A script inserted by a scoped element's callback runs right away, in the page's global scope",
			spec: `${HTML}custom-elements.html#scoped-custom-element-registries`,
			html: `<!doctype html>
<html>
	<body>
		<div></div>
		<script>
			var pageGlobal = 'page';
			const registry = new CustomElementRegistry();
			registry.define(
				'scoped-element',
				class extends HTMLElement {
					connectedCallback() {
						const script = document.createElement('script');
						script.textContent = 'log("inserted script", typeof pageGlobal)';
						this.append(script);
						log('connected');
					}
				},
			);
			const shadowRoot = document
				.querySelector('div')
				.attachShadow({ mode: 'open', customElementRegistry: registry });
			shadowRoot.innerHTML = '<scoped-element></scoped-element>';
		</script>
	</body>
</html>`,
			expected: ['inserted script string', 'connected'],
			native: { 'webkit on linux': 'unsupported' },
		},

		// Observers and view transitions
		{
			id: 'intersection-observer-document-root',
			title: 'IntersectionObserver reports a visible element as intersecting when the root is the document',
			spec: 'https://w3c.github.io/IntersectionObserver/#dom-intersectionobserverinit-root',
			html: `<!doctype html>
<html>
	<body>
		<p>visible</p>
		<script>
			const observer = new IntersectionObserver(([entry]) => log(entry.isIntersecting), { root: document });
			log('root is the document:', observer.root === document);
			observer.observe(document.querySelector('p'));
		</script>
	</body>
</html>`,
			expected: ['root is the document: true', 'true'],
		},
		{
			id: 'intersection-observer-viewport-root',
			title: 'IntersectionObserver reports a visible element as intersecting when the root is the viewport',
			spec: 'https://w3c.github.io/IntersectionObserver/#dom-intersectionobserverinit-root',
			html: `<!doctype html>
<html>
	<body>
		<p>visible</p>
		<script>
			const observer = new IntersectionObserver(([entry]) => log(entry.isIntersecting));
			observer.observe(document.querySelector('p'));
		</script>
	</body>
</html>`,
			expected: ['true'],
		},
		{
			id: 'performance-observer-resources',
			title: 'PerformanceObserver reports the scripts, images and stylesheets that the page loads',
			spec: 'https://w3c.github.io/performance-timeline/#queue-the-performanceobserver-task',
			html: `<!doctype html>
<html>
	<head>
		<script>
			const observer = new PerformanceObserver((list) => {
				for (const { name } of list.getEntries()) {
					const file = new URL(name).pathname.split('/').pop();
					if (['image.svg', 'script.js', 'style.css'].includes(file)) log(file);
				}
			});
			observer.observe({ type: 'resource', buffered: true });
		</script>
		<link rel="stylesheet" href="style.css" />
	</head>
	<body>
		<img src="image.svg" />
		<script src="script.js"></script>
	</body>
</html>`,
			files: { 'image.svg': PIXEL, 'script.js': ``, 'style.css': `p { color: green; }` },
			expected: [['image.svg', 'script.js', 'style.css']],
		},
		{
			id: 'performance-observer-paint',
			title: 'PerformanceObserver reports the first contentful paint of the page',
			spec: 'https://w3c.github.io/performance-timeline/#queue-the-performanceobserver-task',
			html: `<!doctype html>
<html>
	<head>
		<script>
			const observer = new PerformanceObserver((list) => {
				if (list.getEntriesByName('first-contentful-paint').length === 1) log('first-contentful-paint');
			});
			observer.observe({ type: 'paint', buffered: true });
		</script>
	</head>
	<body>
		<p>content</p>
	</body>
</html>`,
			expected: ['first-contentful-paint'],
		},
		{
			id: 'view-transition-callback',
			title: 'document.startViewTransition() runs its callback later, and then the transition is ready and finishes',
			spec: 'https://drafts.csswg.org/css-view-transitions-1/#dom-document-startviewtransition',
			html: `<!doctype html>
<html>
	<head>
		<style>
			::view-transition-group(*) {
				animation-duration: 50ms;
			}
		</style>
	</head>
	<body>
		<p>before</p>
		<script>
			window.addEventListener('load', () => {
				const transition = document.startViewTransition(() => {
					log('update');
					document.querySelector('p').textContent = 'after';
				});
				transition.updateCallbackDone.then(() => log('updateCallbackDone'));
				transition.ready.then(
					() => log('ready'),
					() => log('ready rejected'),
				);
				transition.finished.then(() => log('finished'));
				log('listener');
			});
		</script>
	</body>
</html>`,
			expected: ['listener', 'update', 'updateCallbackDone', 'ready', 'finished'],
			settle: 500,
		},

		// Navigation
		{
			id: 'location-reload',
			title: 'location.reload() loads the page again, and runs its scripts once in a new global scope',
			spec: `${HTML}nav-history-apis.html#dom-location-reload`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			log('previous global:', typeof previousGlobal);
			var previousGlobal = true;
			const run = Number(sessionStorage.getItem('run') ?? 0) + 1;
			sessionStorage.setItem('run', run);
			log('inline', run);
			if (run === 1) window.addEventListener('load', () => setTimeout(() => location.reload()));
		</script>
		<script src="script.js"></script>
	</body>
</html>`,
			files: { 'script.js': `log('external', run);` },
			expected: ['previous global: undefined', 'inline 2', 'external 2'],
		},
		{
			id: 'location-href-navigation',
			title: 'Setting location.href loads another page, and runs its scripts once in a new global scope',
			spec: `${HTML}nav-history-apis.html#dom-location-href`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.scripts = (window.scripts ?? 0) + 1;
			log(location.search || 'first page', window.scripts);
			if (!location.search) {
				window.addEventListener('load', () => setTimeout(() => (location.href = '?page=2')));
			}
		</script>
	</body>
</html>`,
			expected: ['?page=2 1'],
		},
		{
			id: 'meta-refresh-hash',
			title: 'A meta refresh to a fragment URL changes location.hash without loading the page again',
			spec: `${HTML}semantics.html#attr-meta-http-equiv-refresh`,
			html: `<!doctype html>
<html>
	<head>
		<meta http-equiv="refresh" content="0; url=#section" />
	</head>
	<body>
		<script>
			log('script');
			setTimeout(() => log(location.hash), 300);
		</script>
	</body>
</html>`,
			expected: ['script', '#section'],
		},
		{
			id: 'meta-refresh-page',
			title: 'A meta refresh loads the next page after the page has loaded, and the scripts of the next page run',
			spec: `${HTML}semantics.html#attr-meta-http-equiv-refresh`,
			html: `<!doctype html>
<html>
	<head>
		<script>
			if (!location.search) {
				const meta = document.createElement('meta');
				meta.httpEquiv = 'refresh';
				meta.content = '0; url=?page=2';
				document.head.append(meta);
			}
		</script>
	</head>
	<body>
		<script>
			log(location.search || 'first page');
		</script>
	</body>
</html>`,
			expected: ['?page=2'],
		},
		{
			id: 'navigation-api-intercept-link',
			title: 'A navigate listener that intercepts a link click handles it in the page, without loading a new one',
			spec: `${HTML}nav-history-apis.html#dom-navigateevent-intercept`,
			html: `<!doctype html>
<html>
	<body>
		<a href="?view=2">view 2</a>
		<script>
			log('script', location.search);
			navigation.addEventListener('navigate', (event) => {
				log('navigate', new URL(event.destination.url).search);
				event.intercept({
					handler: async () => log('handler', location.search),
				});
			});
			if (!location.search) {
				window.addEventListener('load', () => setTimeout(() => document.querySelector('a').click()));
			}
		</script>
	</body>
</html>`,
			expected: ['script ', 'navigate ?view=2', 'handler ?view=2'],
		},
		{
			id: 'navigation-api-intercept-form',
			title: 'A navigate listener can intercept the submission of a form, and gets its data',
			spec: `${HTML}nav-history-apis.html#dom-navigateevent-intercept`,
			html: `<!doctype html>
<html>
	<body>
		<form method="post" action="?view=2">
			<input name="field" value="value" />
		</form>
		<script>
			log('script', location.search);
			navigation.addEventListener('navigate', (event) => {
				log('navigate', event.formData?.get('field'));
				event.intercept({
					handler: async () => log('handler', location.search),
				});
			});
			if (!location.search) {
				window.addEventListener('load', () => setTimeout(() => document.querySelector('form').requestSubmit()));
			}
		</script>
	</body>
</html>`,
			expected: ['script ', 'navigate value', 'handler ?view=2'],
		},
		{
			id: 'navigation-api-history-pushstate',
			title: 'history.pushState() fires navigate on window.navigation before the URL changes',
			spec: `${HTML}nav-history-apis.html#dom-navigateevent-intercept`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			window.addEventListener('load', () => {
				setTimeout(() => {
					navigation.onnavigate = (event) => {
						log(event.navigationType, new URL(event.destination.url).search, location.search === '');
					};
					history.pushState(null, '', '?view=2');
					log('pushed', location.search);
				});
			});
		</script>
	</body>
</html>`,
			expected: ['push ?view=2 true', 'pushed ?view=2'],
		},
		{
			id: 'navigation-api-precommit-handler',
			title: 'The precommitHandler of an intercepted navigation runs before the URL changes, and the handler after it',
			spec: `${HTML}nav-history-apis.html#dom-navigateevent-intercept`,
			html: `<!doctype html>
<html>
	<body>
		<a href="?view=2">view 2</a>
		<script>
			navigation.addEventListener('navigate', (event) => {
				event.intercept({
					precommitHandler: async () => log('precommitHandler', location.search === ''),
					handler: async () => log('handler', location.search),
				});
			});
			log('script', location.search);
			if (!location.search) {
				window.addEventListener('load', () => setTimeout(() => document.querySelector('a').click()));
			}
		</script>
	</body>
</html>`,
			expected: ['script ', 'precommitHandler true', 'handler ?view=2'],
		},
		{
			id: 'page-lifecycle-listeners',
			title: 'Leaving the page fires beforeunload, pagehide, and visibilitychange with a hidden visibilityState',
			spec: `${HTML}document-lifecycle.html#unload-a-document`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const events = JSON.parse(sessionStorage.getItem('events') ?? 'null');
			function record(event) {
				const events = JSON.parse(sessionStorage.getItem('events') ?? '[]');
				events.push(event.type + ' ' + document.visibilityState);
				sessionStorage.setItem('events', JSON.stringify(events));
			}

			if (!events) {
				window.addEventListener('beforeunload', (event) => record(event));
				window.addEventListener('pagehide', (event) => record(event));
				document.addEventListener('visibilitychange', (event) => record(event));
				window.addEventListener('load', () => setTimeout(() => location.reload()));
			} else {
				events.forEach((event) => log(event));
			}
		</script>
	</body>
</html>`,
			expected: ['beforeunload visible', 'pagehide visible', 'visibilitychange hidden'],
		},
		{
			id: 'page-lifecycle-listeners-top-reload',
			title: 'The page gets the same events when the top page is reloaded, as with the reload button of the browser',
			spec: `${HTML}document-lifecycle.html#unload-a-document`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const events = JSON.parse(sessionStorage.getItem('events') ?? 'null');
			function record(event) {
				const events = JSON.parse(sessionStorage.getItem('events') ?? '[]');
				events.push(event.type + ' ' + document.visibilityState);
				sessionStorage.setItem('events', JSON.stringify(events));
			}

			if (!events) {
				window.addEventListener('beforeunload', (event) => record(event));
				window.addEventListener('pagehide', (event) => record(event));
				document.addEventListener('visibilitychange', (event) => record(event));
				window.addEventListener('load', () => setTimeout(() => top.location.reload()));
			} else {
				events.forEach((event) => log(event));
			}
		</script>
	</body>
</html>`,
			expected: ['beforeunload visible', 'pagehide visible', 'visibilitychange hidden'],
		},
		{
			id: 'page-lifecycle-idl-handlers',
			title: 'Leaving the page runs window.onbeforeunload, window.onpagehide and document.onvisibilitychange',
			spec: `${HTML}document-lifecycle.html#unload-a-document`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const events = JSON.parse(sessionStorage.getItem('events') ?? 'null');
			function record(event) {
				const events = JSON.parse(sessionStorage.getItem('events') ?? '[]');
				events.push(event.type + ' ' + document.visibilityState);
				sessionStorage.setItem('events', JSON.stringify(events));
			}

			if (!events) {
				window.onbeforeunload = (event) => record(event);
				window.onpagehide = (event) => record(event);
				document.onvisibilitychange = (event) => record(event);
				window.addEventListener('load', () => setTimeout(() => location.reload()));
			} else {
				events.forEach((event) => log(event));
			}
		</script>
	</body>
</html>`,
			expected: ['beforeunload visible', 'pagehide visible', 'visibilitychange hidden'],
		},
		{
			id: 'page-unload-event',
			title: 'Leaving the page fires unload after the page is hidden, except in Chromium, which has turned it off',
			spec: `${HTML}document-lifecycle.html#unload-a-document`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const events = JSON.parse(sessionStorage.getItem('events') ?? 'null');
			function record(event) {
				const events = JSON.parse(sessionStorage.getItem('events') ?? '[]');
				events.push(event.type + ' ' + document.visibilityState);
				sessionStorage.setItem('events', JSON.stringify(events));
			}

			if (!events) {
				window.addEventListener('beforeunload', (event) => record(event));
				window.addEventListener('unload', (event) => record(event));
				window.addEventListener('load', () => setTimeout(() => location.reload()));
			} else {
				events.forEach((event) => log(event));
			}
		</script>
	</body>
</html>`,
			expected: ['beforeunload visible', 'unload hidden'],
			native: { chromium: ['beforeunload visible'] },
		},
		{
			id: 'no-callbacks-after-page-is-left',
			title: 'Timers and messages that are still pending when the page is left never run',
			spec: `${HTML}webappapis.html#check-if-we-can-run-script`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			const run = (name) => sessionStorage.setItem('ran', (sessionStorage.getItem('ran') ?? '') + name);
			if (!location.search) {
				window.onpagehide = () => {
					run('pagehide');
					setTimeout(() => run(' timer'));
					const { port1, port2 } = new MessageChannel();
					port1.onmessage = () => run(' message');
					port2.postMessage('');
				};
				window.addEventListener('load', () => setTimeout(() => (location.href = '?page=2')));
			} else {
				log('page 2');
				setTimeout(() => log(sessionStorage.getItem('ran')), 200);
			}
		</script>
	</body>
</html>`,
			expected: ['page 2', 'pagehide'],
		},
		{
			id: 'no-script-after-page-is-left',
			title: 'A script that is still loading when the page is left never runs',
			spec: `${HTML}webappapis.html#check-if-we-can-run-script`,
			html: `<!doctype html>
<html>
	<body>
		<script>
			if (!location.search) {
				const script = document.createElement('script');
				script.src = 'slow.js';
				document.body.append(script);
				setTimeout(() => (location.href = '?page=2'), 100);
			} else {
				log('page 2');
				setTimeout(() => log('slow.js:', sessionStorage.getItem('slow.js')), 500);
			}
		</script>
	</body>
</html>`,
			files: { 'slow.js': { body: `sessionStorage.setItem('slow.js', 'ran');`, delay: 300 } },
			expected: ['page 2', 'slow.js: null'],
		},
	],
	untested: [
		{
			id: 'location-reload-unbound-fragment',
			title: 'location.reload() and navigations in a fragment that is not bound to the URL of the app (src attribute)',
			spec: `${HTML}nav-history-apis.html#dom-location-reload`,
			reason:
				'The matrix loads every page as a bound fragment. location-reload and location-href-navigation cover those.',
			prediction:
				"Doesn't work: the library removes the content of the fragment and logs a warning, and doesn't load the next page.",
		},
		{
			id: 'custom-element-form-state-restore',
			title: 'formStateRestoreCallback runs when the browser restores or autofills the value of a custom element',
			spec: `${HTML}custom-elements.html#concept-custom-element-definition-lifecycle-callbacks`,
			reason:
				'It needs autofill, or a session history traversal that restores form state, which automated browsers do not do reliably.',
			prediction: "Differs: the element is in the app shell's document, which restores its own form state.",
		},
		{
			id: 'window-resize-by-user',
			title: 'window.onresize and document.onvisibilitychange run when the user resizes or hides the window',
			spec: `${HTML}webappapis.html#event-handlers-on-elements,-document-objects,-and-window-objects`,
			reason:
				'A page can not resize or hide its own window. window-onresize-document-onvisibilitychange dispatches the events instead.',
			prediction:
				"Works: the library adds `resize` listeners to the window of the app shell, and the browser fires `visibilitychange` on the iframe's document too.",
		},
		{
			id: 'no-script-after-fragment-is-removed',
			title: 'Pending scripts, timers and listeners of a fragment do not run after its <web-fragment> is removed',
			spec: `${HTML}webappapis.html#check-if-we-can-run-script`,
			reason:
				'The app has to remove the fragment, and a standalone page has no counterpart. no-script-after-page-is-left and no-callbacks-after-page-is-left cover a page that is left.',
			prediction:
				'Works: the realm of the fragment is gone with its iframe. The fragment-destruction scenario covers timers, and listeners on the window.',
		},
	],
};
