import { gzipSync } from 'node:zlib';
import type { CDPSession, Page } from '@playwright/test';

/**
 * What Web Fragments itself changes in the realm of the app shell. PR 461 keeps the same list in the `host-purity`
 * playground test, and discussion 370 is about getting it down to nothing.
 */
const ownChanges = [
	/^(CharacterData|Element|Node|EventTarget)\.prototype\.\w+$/,
	/^window\[Symbol\(reframed:\w+\)\]$/,
	// the browser exposes the hidden iframe of the fragment by its name
	/^document\.wf:wpt$/,
];

declare global {
	interface Window {
		__wptHostPage: {
			/** What changed outside of the globals and built-in objects. */
			leaks(): string[];
			/** Describes the globals and built-in objects, or compares them with the description of an untouched page. */
			builtIns(untouched?: string): Promise<string | string[]>;
		};
	}
}

/** A built-in object: how to get to it, and a description of each of its properties. */
type BuiltIn = {
	path: string;
	/** The object that has it, and the property it's in. */
	parent?: number;
	key?: string;
	prototype?: number;
	properties: Record<string, string>;
};

/**
 * Runs in the app shell before any other script, and records what a fragment must not touch: the custom elements, and the
 * document outside of `<web-fragment>`.
 */
function watchHostPage() {
	// init scripts run in iframes too, and so in the fragment
	if (window !== window.top) return;

	const leaks = new Set<string>();
	// oxlint-disable-next-line typescript/unbound-method -- it's called on the registry below
	const { define } = CustomElementRegistry.prototype;
	CustomElementRegistry.prototype.define = function (name, ...rest) {
		if (!/^web-fragment(-host)?$/.test(name)) leaks.add(`custom element: ${name}`);
		return define.call(this, name, ...rest);
	};

	const describe = (node: Node) =>
		node instanceof Element
			? `<${node.localName}>`
			: node instanceof Text
				? `text ${JSON.stringify(node.data.trim().slice(0, 40))}`
				: node.nodeName;
	const isOurs = (node: Node) =>
		node.nodeType === Node.ELEMENT_NODE && /^(web-fragment|web-fragment-host)$/.test((node as Element).localName);
	const isBlank = (node: Node) => node.nodeType === Node.TEXT_NODE && !node.nodeValue?.trim();
	const isHiddenIframe = (node: Node) => node instanceof HTMLIFrameElement && node.name === 'wf:wpt';
	new MutationObserver((records) => {
		for (const { type, target, addedNodes, removedNodes, attributeName } of records) {
			// the browser's parser still adds the blank text at the end of the page when the fragment already runs
			if (isHiddenIframe(target) || isBlank(target)) continue;
			// `document.title` of a bound fragment sets the title of the page, which is how it's meant to work
			if (target instanceof HTMLTitleElement || target.parentNode instanceof HTMLTitleElement) continue;
			// the content of the app shell's elements while the browser still parses the page
			if (document.readyState === 'loading') continue;
			const within =
				target instanceof Element && target.closest('web-fragment') ? 'inside <web-fragment>' : 'in the app shell';
			if (type === 'attributes') {
				if (!isOurs(target)) leaks.add(`attribute ${attributeName} of ${describe(target)} changed ${within}`);
				continue;
			}
			if (type === 'characterData') {
				leaks.add(`text changed ${within}`);
				continue;
			}
			for (const node of addedNodes)
				if (!isHiddenIframe(node) && !isOurs(node) && !isBlank(node))
					leaks.add(`${describe(node)} added to ${describe(target)} ${within}`);
			for (const node of removedNodes)
				if (!isHiddenIframe(node) && !isOurs(node) && !isBlank(node))
					leaks.add(`${describe(node)} removed from ${describe(target)} ${within}`);
		}
	}).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

	const stylesheets = document.adoptedStyleSheets.length;

	// The fragment may change the functions that are needed to find that out, so remember them. Don't do anything here
	// that takes time, because it would delay each test.
	const { ownKeys, getOwnPropertyDescriptor, getPrototypeOf } = Reflect;
	const { parse, stringify } = JSON;
	const { Blob, DecompressionStream, Response, Uint8Array } = window;
	const decodeBase64 = window.atob.bind(window);
	// oxlint-disable-next-line typescript/unbound-method -- it's called on the functions below
	const sourceOf = Function.prototype.toString;

	const decompress = (base64: string) => {
		const bytes = Uint8Array.from(decodeBase64(base64), (character) => character.charCodeAt(0));
		return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
	};

	/**
	 * Describes the globals and built-in objects of the page. Given the description of an untouched page, it returns what's
	 * different instead.
	 */
	function describeBuiltIns(untouched?: string): string[] | string {
		const isObject = (value: unknown): value is object =>
			(typeof value === 'object' && value !== null) || typeof value === 'function';

		const describeValue = (value: unknown) =>
			typeof value === 'function'
				? sourceOf.call(value)
				: isObject(value)
					? 'object'
					: `${typeof value} ${String(value)}`;
		// oxlint-disable-next-line typescript/unbound-method -- it only reads their source
		const describe = ({ value, get, set, writable, enumerable, configurable }: PropertyDescriptor) =>
			[writable, enumerable, configurable].map(Number).join('') +
			(get || set ? `${describeValue(get)}${describeValue(set)}` : describeValue(value));
		const propertiesOf = (object: object) => {
			const properties = new Map<string, PropertyDescriptor>();
			for (const key of ownKeys(object)) {
				// window[0], window[1] and so on are the page's iframes
				if (object === window && /^\d+$/.test(String(key))) continue;
				const descriptor = getOwnPropertyDescriptor(object, key)!;
				// Chromium also lists the names of some elements in shadow roots as properties of the document, without a value
				if (object === document && 'value' in descriptor && descriptor.value === undefined) continue;
				properties.set(typeof key === 'symbol' ? `[${String(key)}]` : key, descriptor);
			}
			return properties;
		};
		const pathTo = (path: string, key: string) =>
			path === 'window' && !key.startsWith('[') ? key : path + (key.startsWith('[') ? key : `.${key}`);
		// singletons such as document and history are getters of the window
		const valueOf = (object: object, descriptor: PropertyDescriptor | undefined) => {
			try {
				return object === window && descriptor?.get ? descriptor.get.call(window) : descriptor?.value;
			} catch {
				// some getters throw, for example when the browser blocks the feature
			}
		};

		if (untouched === undefined) {
			const builtIns: BuiltIn[] = [];
			const indexes = new Map<object, number>();
			const queue: { object: object; path: string; parent?: number; key?: string }[] = [
				{ object: window, path: 'window' },
			];
			for (let next = queue.shift(); next; next = queue.shift()) {
				const { object, ...found } = next;
				// all pages of an origin share their storage, also with fragments
				if (indexes.has(object) || object instanceof Storage) continue;
				const parent = indexes.size;
				indexes.set(object, parent);
				const properties = propertiesOf(object);
				builtIns.push({
					...found,
					properties: Object.fromEntries([...properties].map(([key, descriptor]) => [key, describe(descriptor)])),
				});
				for (const [key, descriptor] of properties) {
					const value: unknown = valueOf(object, descriptor);
					if (isObject(value)) queue.push({ object: value, path: pathTo(found.path, key), parent, key });
				}
				const prototype = getPrototypeOf(object);
				if (prototype) queue.push({ object: prototype, path: `${found.path}.__proto__`, parent });
			}
			for (const [object, index] of indexes) builtIns[index]!.prototype = indexes.get(getPrototypeOf(object)!);
			return stringify(builtIns);
		}

		const changes: string[] = [];
		const objects: { object?: object; properties?: Map<string, PropertyDescriptor> }[] = [];
		const builtIns: BuiltIn[] = parse(untouched);
		for (const { path, parent, key, properties } of builtIns) {
			const from = parent === undefined ? undefined : objects[parent]!;
			const object: unknown = !from
				? window
				: from.object &&
					(key === undefined ? getPrototypeOf(from.object) : valueOf(from.object, from.properties!.get(key)));
			// it's gone, which is a change of the object that had it
			if (!isObject(object)) {
				objects.push({});
				continue;
			}
			const current = propertiesOf(object);
			objects.push({ object, properties: current });
			for (const [key, descriptor] of current) {
				if (!Object.hasOwn(properties, key)) {
					changes.push(`${object === window ? 'global' : 'added'}: ${pathTo(path, key)}`);
				} else if (properties[key] !== describe(descriptor)) {
					changes.push(`changed: ${pathTo(path, key)}`);
					// that it's another object says enough, so don't compare its properties too
					current.set(key, {});
				}
			}
			for (const key of Object.keys(properties)) if (!current.has(key)) changes.push(`removed: ${pathTo(path, key)}`);
		}
		builtIns.forEach(({ path, prototype }, index) => {
			const { object } = objects[index]!;
			if (object && getPrototypeOf(object) !== (prototype === undefined ? null : objects[prototype]!.object)) {
				changes.push(`changed: ${path}.__proto__`);
			}
		});
		return changes;
	}

	Object.defineProperty(window, '__wptHostPage', {
		value: {
			leaks: () => [
				...leaks,
				...(document.adoptedStyleSheets.length === stylesheets ? [] : ['stylesheet adopted by the document']),
			],
			async builtIns(untouched?: string) {
				try {
					return describeBuiltIns(untouched && (await decompress(untouched)));
				} catch (error) {
					return [`changed: a built-in function that this check needs (${String(error)})`];
				}
			},
		},
	});
}

export const watchHostPageScript = `(${watchHostPage.toString()})()`;

/**
 * Describes the globals and built-in objects of a page that nothing happened in, for `findLeaks`. It needs to have the
 * same origin and init scripts as the app shell.
 */
export async function describeUntouchedPage(page: Page) {
	const description = (await page.evaluate(() => window.__wptHostPage.builtIns())) as string;
	// It has more than 1 MB, and each test needs it in its page. Sending that takes longer than the whole comparison.
	return gzipSync(description).toString('base64');
}

/** Returns what the fragment left behind in the app shell. */
export async function findLeaks(page: Page, untouchedPage: string): Promise<string[]> {
	const leaks = await page.evaluate(async (untouched) => {
		const hostPage = window.__wptHostPage;
		return hostPage.leaks().concat(await hostPage.builtIns(untouched));
	}, untouchedPage);
	return leaks
		.filter((leak) => {
			const path = leak.replace(/^(global|added|changed|removed): /, '');
			return path !== '__wptHostPage' && !ownChanges.some((change) => change.test(path));
		})
		.sort();
}

/**
 * Records the scripts that run in the realm of the app shell: files and modules that are loaded there, inline scripts,
 * and event handlers in attributes. Only Chromium's debugger can tell in which realm a script runs.
 */
export async function watchHostScripts(page: Page, origin: string) {
	const debug: CDPSession = await page.context().newCDPSession(page);
	const realms = new Map<number, string>();
	const scripts: { realm: number; url: string; isModule?: boolean }[] = [];

	debug.on('Runtime.executionContextCreated', ({ context: { id, auxData } }) => {
		if (auxData?.isDefault) realms.set(id, auxData.frameId);
	});
	debug.on('Debugger.scriptParsed', ({ executionContextId: realm, url, isModule }) =>
		scripts.push({ realm, url, isModule }),
	);
	const [{ frameTree }] = await Promise.all([
		debug.send('Page.getFrameTree'),
		debug.send('Runtime.enable'),
		debug.send('Debugger.enable'),
		// some tests have a `debugger` statement
		debug.send('Debugger.setSkipAllPauses', { skip: true }),
	]);

	// a page that submits a form to itself gets another query
	const withoutQuery = (url: string) => url.replace(/[?#].*$/s, '');
	return (testUrl: string) =>
		scripts
			// the scripts of the app shell, and those that Playwright runs, which have no url
			.filter(
				({ realm, url }) => realms.get(realm) === frameTree.frame.id && url && !url.startsWith(`${origin}/__host/`),
			)
			.map(({ url, isModule }) =>
				withoutQuery(url) === withoutQuery(origin + testUrl)
					? `inline ${isModule ? 'module' : 'script or event handler'}`
					: `${isModule ? 'module' : 'script'}: ${url.replace(origin, '').replace(/^data:.*$/s, 'data url')}`,
			);
}

/** Sorts what was found, and makes a list that stays readable. */
export function summarizeLeaks(found: string[]) {
	const leaks = [...new Set(found)].sort();
	return leaks.length > longestList ? [...leaks.slice(0, longestList), `${leaks.length - longestList} more`] : leaks;
}
const longestList = 20;
