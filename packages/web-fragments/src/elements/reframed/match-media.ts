import { createCleanup } from './utils/cleanup';

type ListenerArguments = [
	type: string,
	listener: EventListenerOrEventListenerObject | null,
	options?: boolean | EventListenerOptions,
];

/**
 * Removes the listeners of the fragment's media query lists when the signal is aborted. The lists belong to the main
 * window, because that's where the fragment is rendered, and the browser keeps a list with listeners for as long as the
 * page, and with it all that the listeners use.
 *
 * `onAdd()` and `onRemove()` must be called with what reframed registers. The methods of the lists stay the browser's, so
 * that the fragment can patch them on the prototypes.
 */
export function trackMediaQueryLists(signal: AbortSignal) {
	/** The listeners of each list, by phase and event type. */
	const listenersOfLists = new WeakMap<EventTarget, Map<string, Set<EventListenerOrEventListenerObject>>>();
	const removeWhenDestroyed = createCleanup<MediaQueryList>(signal, (list) => {
		setOnchange.call(list, null);
		for (const [key, listeners] of listenersOfLists.get(list)!) {
			const [capture, type] = key.split(' ');
			for (const listener of listeners) nativeRemoveEventListener.call(list, type, listener, capture === 'true');
		}
	});
	const getKey = ([type, , options]: ListenerArguments) =>
		`${typeof options === 'object' ? !!options?.capture : !!options} ${type}`;

	return {
		track(list: MediaQueryList): MediaQueryList {
			listenersOfLists.set(list, new Map());
			removeWhenDestroyed(list);
			return list;
		},
		onAdd(target: EventTarget, args: ListenerArguments) {
			const listenersByKey = listenersOfLists.get(target);
			if (!listenersByKey || !args[1]) return;
			const key = getKey(args);
			const listeners = listenersByKey.get(key) ?? new Set();
			listenersByKey.set(key, listeners.add(args[1]));
		},
		onRemove(target: EventTarget, args: ListenerArguments) {
			if (args[1]) listenersOfLists.get(target)?.get(getKey(args))?.delete(args[1]);
		},
	};
}

const setOnchange = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'onchange')!.set!;
const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
