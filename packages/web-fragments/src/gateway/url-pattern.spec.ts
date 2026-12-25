import { createURLPatternLoader, type URLPatternConstructor } from './url-pattern';
import { URLPattern as URLPatternPolyfill } from 'urlpattern-polyfill/urlpattern';
import { afterEach, describe, test, expect, vi } from 'vitest';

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

	describe('in a Service Worker', () => {
		test('throws an error for browsers instead of loading the polyfill, which a Service Worker cannot import', async () => {
			const importPolyfill = vi.fn(async () => polyfillModule);
			const loader = createURLPatternLoader(
				importPolyfill,
				() => undefined,
				() => true,
			);

			expect(() => loader.get()).toThrow(
				/this browser has no URLPattern.*import 'urlpattern-polyfill';.*Service Worker/,
			);
			const error = await loader.load()!.catch((e) => e);
			expect(error.message).toMatch(/this browser has no URLPattern/);
			expect(error.message).not.toMatch(/Node\.js/);
			expect(error.message).toContain(
				'https://web-fragments.dev/documentation/service-worker#browsers-without-urlpattern',
			);
			expect(() => loader.get()).toThrow(error);
			expect(importPolyfill).not.toHaveBeenCalled();
		});

		test('uses a URLPattern that the Service Worker imported', () => {
			const loader = createURLPatternLoader(
				async () => polyfillModule,
				() => NativeURLPattern,
				() => true,
			);

			expect(loader.load()).toBeUndefined();
			expect(loader.get()).toBe(NativeURLPattern);
		});
	});

	describe('preload()', () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		test('logs the actionable error once when the polyfill is not installed', async () => {
			const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
			const loader = createURLPatternLoader(
				() => Promise.reject(new Error('not found')),
				() => undefined,
			);

			loader.preload();
			loader.preload();
			const error = await loader.load()!.catch((e) => e);

			expect(consoleError).toHaveBeenCalledTimes(1);
			expect(consoleError).toHaveBeenCalledWith(error);
		});

		test('does nothing when there is a native URLPattern', () => {
			const importPolyfill = vi.fn(async () => polyfillModule);
			createURLPatternLoader(importPolyfill, () => NativeURLPattern).preload();
			expect(importPolyfill).not.toHaveBeenCalled();
		});
	});
});
