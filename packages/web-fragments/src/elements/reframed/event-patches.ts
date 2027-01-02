import { getListenerFragmentWindow } from './main-patches';
import { imitate } from './realm-patches';

type Listener = EventListenerOrEventListenerObject;

/**
 * Keeps the patches that a fragment makes to an event object inside of the fragment.
 *
 * A fragment's DOM is part of the host realm's document, so the app shell, the fragment and any fragments around it all
 * get the same event object. Frameworks patch these objects. Angular's event dispatcher, for example, defines its own
 * `event.stopPropagation`, which isn't configurable. When both the app shell and a fragment do that, the second one
 * throws (issue #400), and otherwise the app shell would run the fragment's method.
 *
 * So the fragment's patches are only on the event while the fragment's listeners run:
 * - the browser gets a wrapper of each listener that the fragment adds. It puts the fragment's patches on the event before
 *   the listener runs, and takes them off afterwards.
 * - what the fragment defines on an event is always configurable, because it couldn't be taken off otherwise.
 *
 * Properties that hide a built-in member of the event count as patches. Properties with other names, such as a custom
 * `event.handled` flag, are how code passes information along with an event, so everyone still sees those. The exception
 * is a property that a listener adds together with a patch. Libraries mark the events that they patched this way, and the
 * mark would keep the app shell's copy of the same library from patching the event too.
 *
 * Events of objects that only the fragment has, such as an XMLHttpRequest, aren't shared, so their listeners aren't
 * wrapped, and patches stay on them.
 *
 * What the fragment's code does with a shared event while none of its listeners runs, for example after an `await`, isn't
 * covered. It gets the event without the fragment's patches, because the app shell can use the event at the same time.
 * What it patches then stays on the event, and so do the patches made by listeners that aren't added with
 * addEventListener(), such as `element.onclick`.
 *
 * See specs/fragment-patches.md for the reasons, and for what was tried before.
 *
 * @returns a function that returns the wrapper to register for a listener, always the same one for the same listener
 */
export function isolateEventPatches(iframeWindow: Window & typeof globalThis) {
	const patchesOfFragment = new WeakMap<Event, PropertyDescriptorMap>();

	const runListener = (event: Event, listener: Listener) => {
		const otherProperties = getProperties(event);
		const fragmentPatches = patchesOfFragment.get(event);
		if (fragmentPatches) defineUnlocked(event, fragmentPatches);
		try {
			if (typeof listener === 'function') listener.call(getCurrentTarget.call(event), event);
			else listener.handleEvent(event);
		} finally {
			// most events are never patched
			if (otherProperties || fragmentPatches || getProperties(event)) takeOffPatches(event, otherProperties ?? {});
		}
	};

	const takeOffPatches = (event: Event, otherProperties: PropertyDescriptorMap) => {
		const prototype = Object.getPrototypeOf(event);
		const previousPatches = patchesOfFragment.get(event) ?? {};
		const properties = getProperties(event) ?? {};
		const changedKeys = Reflect.ownKeys(properties).filter(
			(key) => !isSameProperty(properties[key], otherProperties[key]),
		);
		const listenerPatchedEvent = changedKeys.some(
			(key) => key in prototype && !isSameProperty(properties[key], previousPatches[key]),
		);
		const isPatch = (key: PropertyKey) =>
			key in prototype ||
			Object.hasOwn(previousPatches, key) ||
			(listenerPatchedEvent && !Object.hasOwn(otherProperties, key));

		const patches: PropertyDescriptorMap = {};
		for (const key of changedKeys.filter(isPatch)) {
			patches[key] = properties[key];
			delete (event as any)[key];
		}
		// keep the patches that couldn't be put on the event for this listener, see defineUnlocked()
		for (const key of Reflect.ownKeys(previousPatches)) {
			if (isLocked(event, key)) patches[key] = previousPatches[key];
		}
		if (Reflect.ownKeys(patches).length) patchesOfFragment.set(event, patches);
		else patchesOfFragment.delete(event);

		// put back what the fragment replaced
		for (const key of Reflect.ownKeys(otherProperties)) {
			if (key in prototype) defineUnlocked(event, { [key]: otherProperties[key] });
		}
	};

	keepEventPropertiesConfigurable(iframeWindow);

	// The browser ignores a listener that is added twice, and removes it by identity, so a listener has only one wrapper.
	type Wrapper = EventListenerObject & { listener: Listener };
	const wrappers = new WeakMap<Listener, Wrapper>();
	const { Object: iframeObject } = iframeWindow;
	// Frameworks add more than a hundred listeners, so the wrappers share one function to save memory.
	function handleEvent(this: Wrapper, event: Event) {
		runListener(event, this.listener);
	}

	return (listener: Listener): EventListenerObject => {
		let wrapper = wrappers.get(listener);
		if (!wrapper) {
			// The browser goes by the realm of the object that it calls. With an object of the fragment realm, it reports errors to
			// the fragment's window.onerror, sets the fragment's window.event, and stops calling the listener once the fragment is
			// gone. A function created here would belong to the host realm.
			wrapper = new iframeObject() as Wrapper;
			wrapper.listener = listener;
			wrapper.handleEvent = handleEvent;
			wrappers.set(listener, wrapper);
		}
		return wrapper;
	};
}

/**
 * Returns whether an object, such as a listener or an event target, belongs to the fragment realm.
 */
export function isFromFragment(object: unknown, iframeWindow: Window): boolean {
	return getListenerFragmentWindow(object) === iframeWindow;
}

/**
 * Read an event the way the browser defines it, also when somebody patched the event.
 */
const getCurrentTarget = Object.getOwnPropertyDescriptor(Event.prototype, 'currentTarget')!.get!;
const getTarget = Object.getOwnPropertyDescriptor(Event.prototype, 'target')!.get!;
const composedPath = Event.prototype.composedPath;
export const getNativeTarget = (event: Event): EventTarget => getTarget.call(event);
export const getNativeComposedPath = (event: Event): EventTarget[] => composedPath.call(event);

/**
 * Makes everything that the fragment's code defines on an event configurable.
 */
function keepEventPropertiesConfigurable(iframeWindow: Window & typeof globalThis) {
	const isPrototypeOf = Object.prototype.isPrototypeOf;
	const iframeEventPrototype = iframeWindow.Event.prototype;
	// not `instanceof`, which reframed patches with a slower check
	const isEvent = (object: unknown) =>
		isPrototypeOf.call(Event.prototype, object as object) || isPrototypeOf.call(iframeEventPrototype, object as object);

	const makeConfigurable = (object: object, key: PropertyKey, descriptor: PropertyDescriptor) => {
		if (descriptor?.configurable || !isEvent(object)) return descriptor;
		// what is locked already, such as `isTrusted`, can't be unlocked, and the browser throws for it if needed
		if (isLocked(object, key)) return descriptor;
		// an invalid descriptor must keep throwing
		if (typeof descriptor !== 'object' || descriptor === null) return descriptor;
		// inherits from the descriptor instead of copying it, because a descriptor's fields can be inherited too
		return Object.create(descriptor, { configurable: { value: true } });
	};

	const { Object: iframeObject, Reflect: iframeReflect } = iframeWindow;
	const { defineProperty, defineProperties } = iframeObject;
	const reflectDefineProperty = iframeReflect.defineProperty;

	// assigned, so that they stay writable and configurable, and not enumerable, like the native methods
	iframeObject.defineProperty = looksNative(
		defineProperty,
		(object: object, key: PropertyKey, descriptor: PropertyDescriptor) =>
			defineProperty(object, key, makeConfigurable(object, key, descriptor)),
	) as typeof defineProperty;
	iframeObject.defineProperties = looksNative(
		defineProperties,
		(object: object, descriptors: PropertyDescriptorMap) => {
			if (isEvent(object) && typeof descriptors === 'object' && descriptors !== null) {
				const configurable: PropertyDescriptorMap = {};
				for (const key of Reflect.ownKeys(descriptors)) {
					if (!Object.prototype.propertyIsEnumerable.call(descriptors, key)) continue;
					configurable[key] = makeConfigurable(object, key, descriptors[key]);
				}
				descriptors = configurable;
			}
			return defineProperties(object, descriptors);
		},
	) as typeof defineProperties;
	iframeReflect.defineProperty = looksNative(
		reflectDefineProperty,
		(object: object, key: PropertyKey, descriptor: PropertyDescriptor) =>
			reflectDefineProperty(object, key, makeConfigurable(object, key, descriptor)),
	);
}

/**
 * Returns the replacement of a native function with the source text of a native function. Libraries such as lodash check
 * it, and don't use an `Object.defineProperty` that looks like a polyfill.
 */
function looksNative<T extends (...args: any[]) => unknown>(native: Function, replacement: T): T {
	return imitate(replacement.bind(null) as T, native);
}

/**
 * Returns the event's own properties that can be taken off, or undefined if there are none.
 */
function getProperties(event: Event): PropertyDescriptorMap | undefined {
	let properties: PropertyDescriptorMap | undefined;
	for (const key of Reflect.ownKeys(event)) {
		// the browser defines it on every event
		if (key === 'isTrusted') continue;
		const descriptor = Object.getOwnPropertyDescriptor(event, key)!;
		if (descriptor.configurable) (properties ??= {})[key] = descriptor;
	}
	return properties;
}

/**
 * Defines properties on an event, except for those that the app shell locked. Its own patches aren't always configurable,
 * and a fragment's listeners on its window and document can run after the app shell's.
 */
function defineUnlocked(event: Event, properties: PropertyDescriptorMap) {
	for (const key of Reflect.ownKeys(properties)) {
		if (!isLocked(event, key)) Object.defineProperty(event, key, properties[key]);
	}
}

function isLocked(object: object, key: PropertyKey) {
	return Object.getOwnPropertyDescriptor(object, key)?.configurable === false;
}

function isSameProperty(a: PropertyDescriptor, b: PropertyDescriptor | undefined) {
	return !!b && Object.is(a.value, b.value) && a.get === b.get && a.set === b.set;
}
