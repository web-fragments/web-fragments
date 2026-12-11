import { createURLPatternLoader, type URLPatternConstructor } from './url-pattern';
import { URLPattern as URLPatternPolyfill } from 'urlpattern-polyfill/urlpattern';
import { describe, test, expect, vi } from 'vitest';

const polyfillModule = { URLPattern: URLPatternPolyfill };
const NativeURLPattern = URLPatternPolyfill as unknown as URLPatternConstructor;

describe('createURLPatternLoader()', () => {
	test('uses the native URLPattern without loading the polyfill', () => {
		const importPolyfill = vi.fn(async () => polyfillModule);
		const loader = createURLPatternLoader(importPolyfill, () => NativeURLPattern);

		expect(loader.load()).toBeUndefined();
		expect(loader.isReady()).toBe(true);
		expect(loader.get()).toBe(NativeURLPattern);
		expect(importPolyfill).not.toHaveBeenCalled();
	});

	test('loads the polyfill once when there is no native URLPattern', async () => {
		const importPolyfill = vi.fn(async () => polyfillModule);
		const loader = createURLPatternLoader(importPolyfill, () => undefined);

		expect(loader.isReady()).toBe(false);
		const loading = loader.load();
		expect(loading).toBeInstanceOf(Promise);
		expect(loader.load()).toBe(loading);
		await loading;

		expect(loader.isReady()).toBe(true);
		expect(loader.get()).toBe(URLPatternPolyfill);
		expect(loader.load()).toBeUndefined();
		expect(importPolyfill).toHaveBeenCalledTimes(1);
	});

	test('throws an actionable error when the polyfill is not installed', async () => {
		const cause = new Error("Cannot find package 'urlpattern-polyfill'");
		const loader = createURLPatternLoader(
			() => Promise.reject(cause),
			() => undefined,
		);

		const error = await loader.load()!.catch((e) => e);
		expect(error.message).toMatch(/no URLPattern.*npm install urlpattern-polyfill.*Node\.js 24/);
		expect(error.cause).toBe(cause);
		expect(() => loader.get()).toThrow(error);
		await expect(loader.load()).rejects.toBe(error);
	});

	test('throws an actionable error when URLPattern is used before the polyfill has loaded', () => {
		const loader = createURLPatternLoader(
			async () => polyfillModule,
			() => undefined,
		);

		expect(() => loader.get()).toThrow(/no URLPattern.*import 'urlpattern-polyfill'/);
	});

	test('picks up a URLPattern that becomes global later, for example from `import "urlpattern-polyfill"`', () => {
		let global: URLPatternConstructor | undefined;
		const loader = createURLPatternLoader(
			async () => polyfillModule,
			() => global,
		);

		expect(loader.isReady()).toBe(false);
		global = NativeURLPattern;
		expect(loader.get()).toBe(NativeURLPattern);
	});
});
