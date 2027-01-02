/**
 * Helpers that install reframed's own patches in a fragment realm in a way that leaves room for the fragment's patches.
 *
 * Apps, and the libraries they use, monkey-patch browser APIs. Code in a fragment must be able to do that just like on a
 * page of its own: its patches work for the fragment, and never affect the host realm or other fragments. So reframed's
 * patches have the same shape as the native members they replace. They are on the same object (usually a prototype), and
 * they are as configurable and writable. A fragment's patch of either the instance or the prototype then goes on top.
 *
 * See specs/fragment-patches.md for the whole design.
 */

/** A replacement for a method, or for the getter and setter of an attribute. */
type Patch = { value: Function } | { get: () => unknown; set?: (value: any) => void };

/**
 * Finds the native member that `target` has or inherits.
 */
export function findNative(target: object, key: PropertyKey) {
	for (let owner: object | null = target; owner; owner = Object.getPrototypeOf(owner)) {
		const descriptor = Object.getOwnPropertyDescriptor(owner, key);
		if (descriptor) return { owner, descriptor };
	}
	return undefined;
}

/**
 * Replaces members of `target`, an object of the fragment realm such as its document, where the browser defines them.
 *
 * Most members are defined on a prototype, which other objects share. For those objects, such as a document created with
 * `createHTMLDocument()`, the members keep working as before.
 */
export function patchMembers(target: object, patches: { [key: string]: Patch }) {
	const isWindow = 'window' in target && target.window === target;
	for (const [key, patch] of Object.entries(patches)) {
		const native = findNative(target, key);
		const owner = native?.owner ?? target;
		const enumerable = native?.descriptor.enumerable ?? true;

		if ('value' in patch) {
			const nativeMethod = native?.descriptor.value;
			// a computed method name gives the function the name of the native method
			const patchedMethod = {
				[key](this: unknown, ...args: unknown[]) {
					// browsers call a method without an object, such as `dispatchEvent(event)`, on the window
					const isTarget = this === target || (this == null && isWindow);
					return Reflect.apply(isTarget ? patch.value : nativeMethod, isTarget ? target : this, args);
				},
			}[key];
			if (nativeMethod) imitate(patchedMethod, nativeMethod);
			Object.defineProperty(owner, key, { value: patchedMethod, configurable: true, enumerable, writable: true });
			continue;
		}

		const { get: nativeGet, set: nativeSet } = native?.descriptor ?? {};
		const accessors = {
			get(this: unknown) {
				return this === target ? patch.get.call(target) : nativeGet?.call(this);
			},
			set(this: unknown, value: unknown) {
				if (this !== target) {
					nativeSet?.call(this, value);
				} else if (patch.set) {
					patch.set.call(target, value);
				} else {
					throw new TypeError(`Cannot set property ${key} of a fragment's ${target.constructor.name}`);
				}
			},
		};
		if (nativeGet) imitate(accessors.get, nativeGet);
		if (nativeSet) imitate(accessors.set, nativeSet);
		Object.defineProperty(owner, key, {
			configurable: true,
			enumerable,
			get: accessors.get,
			set: patch.set || nativeSet ? accessors.set : undefined,
		});
	}
}

/**
 * Makes a function that replaces a native one look like it to the fragment: with the same name and `length`, and as a
 * function of the fragment realm, so that `instanceof Function` works, and the fragment's patches to `Function.prototype` apply.
 */
export function imitate<T extends Function>(replacement: T, native: Function): T {
	for (const key of ['name', 'length'] as const) {
		// each property takes memory in every fragment
		if (replacement[key] !== native[key]) {
			Object.defineProperty(replacement, key, { value: native[key], configurable: true });
		}
	}
	return Object.setPrototypeOf(replacement, Object.getPrototypeOf(native));
}

/**
 * Makes an object of the fragment realm, such as its `navigator`, act on the host realm's counterpart.
 *
 * The fragment keeps an object and a prototype of its own to patch. Giving it the host realm's object instead would let
 * its patches through to the app shell and to the other fragments.
 *
 * Members that match `skip` keep acting on the fragment's own object.
 */
export function delegateMembers<T extends object>(local: T, host: T, skip?: RegExp) {
	const prototype = Object.getPrototypeOf(local);
	// These are many members, and each function takes memory in every fragment. So don't use patchMembers(), which needs
	// more, and don't imitate the native getters and setters, which hardly any code looks at.
	const hostPrototype = Object.getPrototypeOf(host);
	for (const key of Object.getOwnPropertyNames(prototype)) {
		if (key === 'constructor' || skip?.test(key)) continue;
		// Browsers create the function of a getter when something first asks for it. The host realm's works for objects of any
		// realm, and asking for that one creates it once for the page instead of once per fragment.
		const hostDescriptor = Object.getOwnPropertyDescriptor(hostPrototype, key);
		const descriptor: PropertyDescriptor = hostDescriptor?.get
			? hostDescriptor
			: Object.getOwnPropertyDescriptor(prototype, key)!;
		if (typeof descriptor.value === 'function') {
			const nativeMethod = descriptor.value;
			descriptor.value = imitate(function (this: unknown, ...args: unknown[]) {
				return this === local ? (host as any)[key](...args) : Reflect.apply(nativeMethod, this, args);
			}, nativeMethod);
		} else if (descriptor.get) {
			const { get: nativeGet, set: nativeSet } = descriptor;
			descriptor.get = function (this: unknown) {
				return this === local ? (host as any)[key] : nativeGet!.call(this);
			};
			if (nativeSet) {
				descriptor.set = function (this: unknown, value: unknown) {
					if (this === local) (host as any)[key] = value;
					else nativeSet.call(this, value);
				};
			}
		}
		Object.defineProperty(prototype, key, descriptor);
	}
}

/**
 * Creates the fragment realm's version of a constructor whose instances must belong to the host realm.
 *
 * It creates the same objects as the host realm's constructor, but has a prototype of its own for the fragment to patch.
 */
export function subclassHostConstructor<T extends new (...args: any[]) => object>(HostConstructor: T): T {
	const FragmentConstructor = class extends HostConstructor {
		constructor(...args: any[]) {
			super(...args);
			// The host's zone.js replaces some constructors, and its instances have an enumerable property for internal use. The
			// fragment's zone.js would copy it to its own replacement, which uses the same name, and then call itself forever.
			for (const key of Object.keys(this)) Object.defineProperty(this, key, { enumerable: false });
		}
	};
	const { constructor: _, ...members } = Object.getOwnPropertyDescriptors<any>(HostConstructor.prototype);
	Object.defineProperties(FragmentConstructor.prototype, members);
	Object.defineProperties(FragmentConstructor, {
		name: { value: HostConstructor.name, configurable: true },
		length: { value: HostConstructor.length, configurable: true },
		// the browser creates some instances itself, such as the CSSStyleSheet of a <style> element
		[Symbol.hasInstance]: {
			value(this: Function, instance: unknown) {
				return this === FragmentConstructor
					? instance instanceof HostConstructor
					: Function.prototype[Symbol.hasInstance].call(this, instance);
			},
			configurable: true,
		},
	});
	return FragmentConstructor;
}

/**
 * Makes an object that the host realm created for the fragment inherit from the fragment realm's prototype, so that the
 * fragment's patches to the prototype apply to it. The browser's own methods work on objects of any realm.
 */
export function adopt<T extends object>(object: T, prototype: object): T {
	if (Object.getPrototypeOf(object) !== prototype) Object.setPrototypeOf(object, prototype);
	return object;
}
