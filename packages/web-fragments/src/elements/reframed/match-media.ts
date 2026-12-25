import { createCleanup } from './utils/cleanup';

type Listener = EventListenerOrEventListenerObject | null;

/**
 * Returns `matchMedia()` of the main window, whose listeners are removed when the signal is aborted. The browser keeps a
 * media query list with listeners for as long as the page, and with it all that the listeners use.
 */
export function createMatchMedia(mainWindow: Window, signal: AbortSignal): Window['matchMedia'] {
	const removeListeners = new WeakMap<MediaQueryList, () => void>();
	const removeWhenDestroyed = createCleanup<MediaQueryList>(signal, (list) => removeListeners.get(list)!());

	return (query) => {
		const list = mainWindow.matchMedia(query);
		const { addEventListener, removeEventListener } = list;
		const onchange = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(list), 'onchange')!;

		/** The listeners by event type and phase. */
		const listeners = new Map<string, Set<Listener>>();
		const getListeners = (type: string, options?: boolean | EventListenerOptions) => {
			const key = `${typeof options === 'object' ? !!options?.capture : !!options} ${type}`;
			let registered = listeners.get(key);
			if (!registered) listeners.set(key, (registered = new Set()));
			return registered;
		};
		const add = (type: string, listener: Listener, options?: boolean | AddEventListenerOptions) => {
			addEventListener.call(list, type, listener as EventListener, options);
			if (listener) getListeners(type, options).add(listener);
		};
		const remove = (type: string, listener: Listener, options?: boolean | EventListenerOptions) => {
			removeEventListener.call(list, type, listener as EventListener, options);
			getListeners(type, options).delete(listener);
		};
		const methods = {
			addEventListener: add,
			removeEventListener: remove,
			addListener: (listener: Listener) => add('change', listener),
			removeListener: (listener: Listener) => remove('change', listener),
		};
		for (const [name, value] of Object.entries(methods)) {
			Object.defineProperty(list, name, { value, configurable: true, writable: true });
		}

		removeListeners.set(list, () => {
			onchange.set!.call(list, null);
			for (const [key, registered] of listeners) {
				const [capture, type] = key.split(' ');
				for (const listener of registered) removeEventListener.call(list, type, listener!, capture === 'true');
			}
		});
		removeWhenDestroyed(list);
		return list;
	};
}
