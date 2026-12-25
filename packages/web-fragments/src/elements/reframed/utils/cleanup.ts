/**
 * Returns a function that registers objects to be cleaned up when the signal is aborted. An object that nothing else
 * refers to anymore can still be garbage-collected before that.
 */
export function createCleanup<T extends object>(signal: AbortSignal, cleanUp: (object: T) => void) {
	const refs = new Set<WeakRef<T>>();
	const collected = new FinalizationRegistry<WeakRef<T>>((ref) => refs.delete(ref));
	const onAbort = () => {
		for (const ref of refs) {
			const object = ref.deref();
			if (object) cleanUp(object);
		}
	};
	signal.addEventListener('abort', onAbort, { once: true });
	return (object: T) => {
		const ref = new WeakRef(object);
		refs.add(ref);
		collected.register(object, ref);
	};
}
