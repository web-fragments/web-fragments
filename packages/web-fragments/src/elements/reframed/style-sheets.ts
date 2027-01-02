import type { ReframedShadowRoot } from './reframed';

/**
 * Returns `document.styleSheets` for a fragment: the style sheets of its shadow root, without the one of ours.
 *
 * The default styles of `<wf-html>` and the others are the first `<style>` in the shadow root. They can't be an adopted
 * style sheet, which wouldn't be in this list, because those come last in the cascade. The defaults are in a layer that
 * has to be declared before the layers of the app, so that the app can override them.
 */
export function createStyleSheetList(root: ReframedShadowRoot): StyleSheetList {
	const all = root.styleSheets;
	// The browser leaves out a style sheet that it blocked because of a Content Security Policy.
	const hidden = () => (all[0]?.ownerNode?.parentNode === root ? 1 : 0);
	const length = () => all.length - hidden();
	const toIndex = (property: PropertyKey) =>
		typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property) ? Number(property) : undefined;
	/** The property of the real list, if there is one. */
	const shift = (property: PropertyKey) => {
		const index = toIndex(property);
		return index === undefined ? property : String(index + hidden());
	};

	const item = new Proxy(all.item, {
		apply(item, _, args) {
			// without an argument, this throws an error like the native function
			if (!args.length) return Reflect.apply(item, all, []);
			// converts the index like the native function, so that `item(-1)` doesn't return our style sheet
			return all[(args[0] >>> 0) + hidden()] ?? null;
		},
	});

	return new Proxy(all, {
		get(all, property) {
			if (property === 'length') return length();
			if (property === 'item') return item;
			return Reflect.get(all, shift(property));
		},
		has: (all, property) => Reflect.has(all, shift(property)),
		getOwnPropertyDescriptor: (all, property) => Reflect.getOwnPropertyDescriptor(all, shift(property)),
		ownKeys: (all) =>
			Reflect.ownKeys(all).filter((key) => {
				const index = toIndex(key);
				return index === undefined || index < length();
			}),
	});
}
