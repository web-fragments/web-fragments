type Callback = (type: 'load' | 'error' | undefined) => void;

/** What to call for the next load or error event of an element. */
const callbacks = new WeakMap<Element, Set<Callback>>();
const trackedRoots = new WeakSet<Node>();

/**
 * Makes sure that `onSettled()` learns of all load and error events of the elements in a document or shadow root. Must be
 * called before any script of the fragment runs, because a listener that the page has added earlier can stop an event.
 */
export function trackResourceEvents(root: Node, signal?: AbortSignal) {
	if (trackedRoots.has(root)) return;
	trackedRoots.add(root);
	for (const type of ['load', 'error'] as const) {
		const onCapture = ({ target }: Event) => {
			const waiting = callbacks.get(target as Element);
			// after the listeners of the page
			if (waiting) setTimeout(() => waiting.forEach((callback) => callback(type)));
		};
		nativeAddEventListener.call(root, type, onCapture, { capture: true, signal });
	}
}

/**
 * Waits for a load or error event of an element, or until the element is removed.
 *
 * @param callback called with the type of the event after all of its listeners, or with undefined if there is no event
 */
export function onSettled(element: Element, callback: Callback, { signal }: { signal: AbortSignal }) {
	trackResourceEvents(nativeGetRootNode.call(element));
	const waiting = callbacks.get(element) ?? new Set();
	callbacks.set(element, waiting.add(callback));
	for (const type of ['load', 'error'] as const) {
		nativeAddEventListener.call(element, type, () => callback(type), { signal });
	}
	const timer = setInterval(() => element.isConnected || callback(undefined), 100);
	signal.addEventListener('abort', () => {
		waiting.delete(callback);
		clearInterval(timer);
	});
}

const nativeAddEventListener = EventTarget.prototype.addEventListener;
const nativeGetRootNode = Node.prototype.getRootNode;
