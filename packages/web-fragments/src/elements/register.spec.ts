import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('./web-fragment', () => ({ WebFragment: class WebFragment {} }));
vi.mock('./web-fragment-host', () => ({ WebFragmentHost: class WebFragmentHost {} }));

import { initializeWebFragments } from './register';
import { WebFragment } from './web-fragment';
import { WebFragmentHost } from './web-fragment-host';

/** A registry that, like the browser's, throws when a name is defined twice. */
function createRegistry() {
	const definitions = new Map<string, unknown>();
	return {
		get: vi.fn((name: string) => definitions.get(name)),
		define: vi.fn((name: string, constructor: unknown) => {
			if (definitions.has(name)) {
				throw new DOMException(`the name "${name}" has already been used with this registry`, 'NotSupportedError');
			}
			definitions.set(name, constructor);
		}),
	};
}

describe('initializeWebFragments', () => {
	let registry: ReturnType<typeof createRegistry>;
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		registry = createRegistry();
		vi.stubGlobal('window', { customElements: registry });
		warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		warnSpy.mockRestore();
	});

	test('registers both elements', () => {
		initializeWebFragments();

		expect(registry.get('web-fragment')).toBe(WebFragment);
		expect(registry.get('web-fragment-host')).toBe(WebFragmentHost);
	});

	test('can be called more than once', () => {
		initializeWebFragments();
		expect(() => initializeWebFragments()).not.toThrow();

		expect(registry.define).toHaveBeenCalledTimes(2);
		expect(warnSpy).not.toHaveBeenCalled();
	});

	test('registers an element that is still missing when the other one is already registered', () => {
		registry.define('web-fragment-host', WebFragmentHost);

		initializeWebFragments();

		expect(registry.get('web-fragment')).toBe(WebFragment);
		expect(warnSpy).not.toHaveBeenCalled();
	});

	test('registers neither element, and warns, when something else defined one of the names', () => {
		class OtherCopyWebFragment {}
		registry.define('web-fragment', OtherCopyWebFragment);

		expect(() => initializeWebFragments()).not.toThrow();

		expect(registry.get('web-fragment')).toBe(OtherCopyWebFragment);
		expect(registry.get('web-fragment-host')).toBeUndefined();
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain('the page already defines <web-fragment>, most likely');
	});

	test('registers neither element, and warns once, when something else defined both names', () => {
		class OtherCopyWebFragment {}
		class OtherCopyWebFragmentHost {}
		registry.define('web-fragment', OtherCopyWebFragment);
		registry.define('web-fragment-host', OtherCopyWebFragmentHost);

		expect(() => initializeWebFragments()).not.toThrow();

		expect(registry.get('web-fragment')).toBe(OtherCopyWebFragment);
		expect(registry.get('web-fragment-host')).toBe(OtherCopyWebFragmentHost);
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain('the page already defines <web-fragment> and <web-fragment-host>');
	});
});
