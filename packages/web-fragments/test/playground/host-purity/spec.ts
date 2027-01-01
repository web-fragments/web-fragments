import { test, expect } from '@playwright/test';
const { beforeEach, step } = test;
import { failOnBrowserErrors } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

/**
 * Everything that Web Fragments is known to change in the host realm.
 *
 * The goal is to get this list down to nothing: remove an entry when Web Fragments stops changing it. Discuss any addition
 * first, because the code of the app shell sees everything we change in its realm.
 * See https://github.com/web-fragments/web-fragments/discussions/370
 */
const knownHostRealmChanges = [
	// script execution and the fragment's DOM
	'CharacterData.prototype.after',
	'CharacterData.prototype.before',
	'CharacterData.prototype.replaceWith',
	'Element.prototype.after',
	'Element.prototype.append',
	'Element.prototype.before',
	'Element.prototype.insertAdjacentElement',
	'Element.prototype.prepend',
	'Element.prototype.replaceChildren',
	'Element.prototype.replaceWith',
	'Node.prototype.appendChild',
	'Node.prototype.getRootNode',
	'Node.prototype.insertBefore',
	'Node.prototype.ownerDocument',
	'Node.prototype.replaceChild',

	// listeners that a fragment adds, for zone.js
	'EventTarget.prototype.addEventListener',
	'EventTarget.prototype.removeEventListener',

	// Bound fragments follow the app shell's navigations with the Navigation API, so history isn't patched. Only in
	// browsers without the Navigation API, which this test doesn't cover, are pushState() and replaceState() patched.

	// flag that keeps the patches above from being installed twice
	'window[Symbol(reframed:initialized)]',

	// the browser exposes the fragment's iframe on the document by its name
	'document.wf:test.host-purity',
];

declare global {
	interface Window {
		recordHostDocument(): void;
		getHostRealmChanges(): string[];
		getHostNodeChanges(): string[];
	}
}

/**
 * Records the host realm before any other script runs, and adds window.getHostRealmChanges(), which returns what was
 * added, replaced or removed since then.
 *
 * It covers the own properties and the prototype of every object it can reach from the window: constructors, their
 * prototypes, and objects behind getters, such as document, history, navigator.permissions and document.body. It
 * follows a getter only on the object that it belongs to, up to two getters away from the window, and only if the getter
 * returns the same object each time.
 *
 * The page calls window.recordHostDocument() right before Web Fragments loads, once the app shell's DOM is parsed. That
 * records the objects that only exist then, such as document.body, and the app shell's DOM nodes, which
 * window.getHostNodeChanges() checks later.
 *
 * What this can't see:
 * - objects that only a method call returns, such as getComputedStyle() or caches.open()
 * - state that isn't a property: event listeners, styles, the custom element registry, document.title and the like
 * - a change that is undone before the check runs
 */
function recordHostRealm() {
	// init scripts run in the fragments' iframes too
	if (window !== window.top) return;

	type Snapshot = {
		path: string;
		getterDepth: number;
		prototype: object | null;
		properties: Map<PropertyKey, PropertyDescriptor>;
	};
	const snapshots = new Map<object, Snapshot>();
	const newOnEachRead = new Set<PropertyDescriptor>();
	const maxGetterDepth = 2;

	const isObject = (value: unknown): value is object =>
		(typeof value === 'object' && value !== null) || typeof value === 'function';

	// The indexed and named entries of live collections, such as document.all or body.childNodes, change with the DOM.
	const isLiveCollection = (value: object) =>
		[
			globalThis.NodeList,
			globalThis.HTMLCollection,
			globalThis.HTMLAllCollection,
			globalThis.NamedNodeMap,
			globalThis.DOMTokenList,
			globalThis.DOMStringMap,
			globalThis.CSSStyleDeclaration,
			globalThis.StyleSheetList,
			globalThis.CSSRuleList,
		].some((constructor) => typeof constructor === 'function' && value instanceof constructor);

	const ownProperties = (object: object) =>
		new Map(
			Reflect.ownKeys(object)
				// window[0], window[1] and so on are the page's iframes
				.filter((key) => !(object === window && /^\d+$/.test(String(key))))
				.map((key) => [key, Object.getOwnPropertyDescriptor(object, key)!]),
		);

	const pathTo = (path: string, key: PropertyKey) => {
		const property = typeof key === 'symbol' ? `[${String(key)}]` : `.${String(key)}`;
		return path === 'window' && typeof key === 'string' ? key : path + property;
	};

	/** Reads a getter on the object it belongs to, if it returns the same object each time and has no side effects. */
	const readGetter = (object: object, get: () => unknown): object | undefined => {
		try {
			const value: unknown = get.call(object);
			if (!isObject(value) || value === window || !Object.is(value, get.call(object))) return;
			if (isLiveCollection(value)) return;
			return value;
		} catch {
			// some getters throw, for example when the browser blocks the feature
		}
	};

	/** Getters that the scan doesn't read, because reading them does more than return a value. */
	const skippedGetters = new Set<string>([
		// a deprecated property, which logs a warning
		'event',
	]);

	type QueueEntry = [path: string, object: object, getterDepth: number];

	const snapshot = (queue: QueueEntry[]) => {
		for (let next = queue.shift(); next; next = queue.shift()) {
			const [path, object, getterDepth] = next;
			if (snapshots.has(object)) continue;
			const properties = ownProperties(object);
			// WebKit returns a new array for a few properties each time they are read, so their values can't be compared
			for (const [key, { value }] of ownProperties(object)) {
				if (!Object.is(value, properties.get(key)?.value)) newOnEachRead.add(properties.get(key)!);
			}
			const prototype = Object.getPrototypeOf(object);
			snapshots.set(object, { path, getterDepth, prototype, properties });
			for (const [key, descriptor] of properties) {
				if (isObject(descriptor.value)) queue.push([pathTo(path, key), descriptor.value, getterDepth]);
			}
			if (prototype) queue.push([`${path}.__proto__`, prototype, getterDepth]);

			queue.push(...getterValues(path, object, getterDepth));
		}
	};

	/**
	 * The objects behind the getters of an object's own properties and of its prototypes, read on the object itself. A
	 * getter on a prototype throws or returns nonsense when it's read on the prototype, so prototypes are skipped.
	 */
	const getterValues = (path: string, object: object, getterDepth: number): QueueEntry[] => {
		if (getterDepth >= maxGetterDepth || isPrototype(object)) return [];
		const values: QueueEntry[] = [];
		const seen = new Set<PropertyKey>();
		for (let owner: object | null = object; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner)) {
			for (const [key, { get }] of ownProperties(owner)) {
				if (seen.has(key)) continue;
				seen.add(key);
				if (!get || (typeof key === 'string' && skippedGetters.has(key))) continue;
				const value = readGetter(object, get);
				if (value) values.push([pathTo(path, key), value, getterDepth + 1]);
			}
		}
		return values;
	};

	/** Whether an object is the prototype of a constructor, such as Node.prototype. */
	const isPrototype = (object: object) => {
		const constructor = Object.getOwnPropertyDescriptor(object, 'constructor')?.value;
		return typeof constructor === 'function' && constructor.prototype === object;
	};

	snapshot([['window', window, 0]]);

	type NodeSnapshot = { node: Node; prototype: object | null };
	let hostNodes: NodeSnapshot[] = [];

	/** The app shell's nodes, in document order, without the contents of shadow roots. */
	const appShellNodes = () => {
		const nodes: Node[] = [];
		const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
		for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) nodes.push(node);
		return nodes;
	};

	window.recordHostDocument = () => {
		// objects such as document.body only exist once the app shell's DOM is parsed
		snapshot([...snapshots].flatMap(([object, { path, getterDepth }]) => getterValues(path, object, getterDepth)));
		hostNodes = appShellNodes().map((node) => ({ node, prototype: Object.getPrototypeOf(node) }));
	};

	window.getHostRealmChanges = () => {
		const changes: string[] = [];
		for (const [object, { path, prototype, properties }] of snapshots) {
			if (Object.getPrototypeOf(object) !== prototype) changes.push(`${path}.__proto__`);
			const current = ownProperties(object);
			for (const key of new Set([...properties.keys(), ...current.keys()])) {
				const before = properties.get(key);
				const after = current.get(key);
				const changed =
					!before ||
					!after ||
					(['value', 'get', 'set', 'writable', 'enumerable', 'configurable'] as const).some(
						(attribute) =>
							!(attribute === 'value' && newOnEachRead.has(before)) && !Object.is(before[attribute], after[attribute]),
					);
				if (changed) changes.push(pathTo(path, key));
			}
		}
		const ownFunctions = new Set(['recordHostDocument', 'getHostRealmChanges', 'getHostNodeChanges']);
		return [...new Set(changes)].filter((change) => !ownFunctions.has(change)).sort();
	};

	/**
	 * Checks that no node of the app shell, including the ones added since window.recordHostDocument(), has properties of
	 * its own, and that each has the prototype the browser gave it. A custom element that is upgraded later gets its
	 * class's prototype, so the check accepts that for elements defined with customElements.define().
	 */
	window.getHostNodeChanges = () => {
		const prototypes = new Map(hostNodes.map(({ node, prototype }) => [node, prototype]));
		const nameOf = (node: Node) =>
			node instanceof Element ? `<${node.localName}${node.id ? `#${node.id}` : ''}>` : node.nodeName;
		const changes: string[] = [];
		// the document itself has own properties, such as location, which getHostRealmChanges() already checks
		for (const node of appShellNodes().filter((node) => node !== document)) {
			const ownKeys = Reflect.ownKeys(node);
			if (ownKeys.length) changes.push(`${nameOf(node)} has own properties: ${ownKeys.map(String).join(', ')}`);
			const prototype = Object.getPrototypeOf(node);
			const customElement = node instanceof Element ? customElements.get(node.localName) : undefined;
			const expected = customElement ? customElement.prototype : prototypes.get(node);
			// a node added since then must have the prototype of the browser's own class for it
			const native = (globalThis as unknown as Record<string, unknown>)[node.constructor.name];
			const isNative = typeof native === 'function' && native.prototype === prototype && snapshots.has(prototype);
			if (expected !== undefined ? prototype !== expected : !isNative) {
				changes.push(`${nameOf(node)} has a different prototype`);
			}
		}
		return changes;
	};
}

test('Web Fragments changes nothing in the host realm except for the known patches', async ({ page }) => {
	await page.addInitScript(recordHostRealm);
	await page.goto('/host-purity/');

	await step('the fragment runs', async () => {
		await expect(page.locator('web-fragment').locator('#status')).toHaveText('done');
	});

	await step('only the known patches are in place', async () => {
		const changes = await page.evaluate(() => window.getHostRealmChanges());
		expect(changes).toEqual([...knownHostRealmChanges].sort());
	});

	await step("the app shell's nodes are untouched", async () => {
		expect(await page.evaluate(() => window.getHostNodeChanges())).toEqual([]);
	});
});
