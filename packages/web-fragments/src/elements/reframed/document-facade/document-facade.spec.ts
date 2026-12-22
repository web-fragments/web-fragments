import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { documentSurface, webrefIdlVersion } from './document-surface.generated';
import { documentMemberClassification } from './document-member-classification';
import { createDocumentOverrides, DocumentOverridesContext } from './document-overrides';
import webrefIdlPackageJson from '@webref/idl/package.json?raw';

function createStubContext(): DocumentOverridesContext {
	return {
		// a browser with view transitions, so that every override is created
		iframeDocument: { startViewTransition() {} } as unknown as Document,
		mainDocument: {} as Document,
		wfDocumentElement: {} as HTMLElement,
		reframedShadowRoot: {} as ShadowRoot,
		boundNavigation: false,
		getIframeDocumentReadyState: () => 'complete',
		getCurrentScript: () => undefined,
	};
}

describe('document member classification', () => {
	it('should only classify members that exist in the spec-defined Document surface', () => {
		const unknownMembers = Object.keys(documentMemberClassification).filter((member) => !(member in documentSurface));

		expect(
			unknownMembers,
			`all classified members must be spec-defined Document members (did a member get renamed or removed ` +
				`from the browser specs? try re-running \`pnpm generate:document-surface\`)`,
		).toEqual([]);
	});

	it('should classify exactly the members implemented by the document overrides as virtualized', () => {
		const classifiedVirtualized = Object.keys(documentMemberClassification)
			.filter((member) => documentMemberClassification[member] === 'virtualized')
			.sort();

		const implementedOverrides = Object.keys(createDocumentOverrides(createStubContext())).sort();

		expect(implementedOverrides).toEqual(classifiedVirtualized);
	});

	it('should be generated from the installed @webref/idl version', () => {
		const installedVersion = JSON.parse(webrefIdlPackageJson).version;

		expect(
			webrefIdlVersion,
			`document-surface.generated.ts is out of date with the installed @webref/idl, run \`pnpm generate:document-surface\``,
		).toBe(installedVersion);
	});
});

describe('installDocumentFacade', () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;
	// the facade keeps page-wide diagnostics state, so every test gets fresh module instances
	let facade: typeof import('./document-facade');
	let debug: typeof import('../../debug');

	beforeEach(async () => {
		warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.resetModules();
		debug = await import('../../debug');
		debug.setDebugEnabled(true);
		facade = await import('./document-facade');
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	const nativePrototype = {
		get title() {
			return 'native title';
		},
		// `write` is a spec-defined Document member that is intentionally not classified
		write() {
			return 'native write';
		},
		// `cookie` is classified as 'native'
		cookie: 'native cookie',
		// `appendChild` is inherited from Node and must pass through silently
		appendChild() {
			return 'native appendChild';
		},
	};

	function createDocumentWithFacade() {
		const doc: any = Object.create(nativePrototype);

		let assignedTitle: string | undefined;
		const uninstall = facade.installDocumentFacade(doc as Document, {
			title: {
				get: () => 'virtual title',
				set: (newTitle: string) => {
					assignedTitle = newTitle;
				},
			},
			querySelector: { value: () => 'virtual querySelector' },
		});

		return { doc, uninstall, getAssignedTitle: () => assignedTitle };
	}

	it('should redirect virtualized members to their overrides', async () => {
		const { doc, getAssignedTitle } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		expect(doc.title).toBe('virtual title');
		expect(doc.querySelector()).toBe('virtual querySelector');

		doc.title = 'new title';
		expect(getAssignedTitle()).toBe('new title');
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('should install virtualized members as own, non-enumerable properties, as reframed did before the facade', () => {
		const { doc } = createDocumentWithFacade();

		expect(Object.prototype.hasOwnProperty.call(doc, 'title')).toBe(true);
		expect(Object.getOwnPropertyDescriptor(doc, 'title')?.get).toBeTypeOf('function');
		expect(Object.getOwnPropertyDescriptor(doc, 'querySelector')?.enumerable).toBe(false);
		expect(Object.keys(doc)).toEqual([]);
	});

	it('should fail assignments to read-only virtualized members like assignments to non-writable properties', () => {
		const { doc } = createDocumentWithFacade();

		expect(() => {
			'use strict';
			doc.querySelector = () => 'hijacked';
		}).toThrow(TypeError);
		expect(doc.querySelector()).toBe('virtual querySelector');
	});

	it('should pass through unaudited spec-defined members and log a one-time diagnostic', async () => {
		const { doc } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		expect(doc.write()).toBe('native write');
		expect(doc.write()).toBe('native write');

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain(`'document.write'`);
	});

	it('should report unaudited members accessed before the diagnostics manifest finished loading', async () => {
		const { doc } = createDocumentWithFacade();

		expect(doc.write()).toBe('native write');
		expect(doc.write()).toBe('native write');
		expect(warnSpy).not.toHaveBeenCalled();

		await facade.loadDocumentDiagnostics();
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain(`'document.write'`);
	});

	it('should pass through members classified as native without a diagnostic', async () => {
		const { doc } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		expect(doc.cookie).toBe('native cookie');
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('should pass through members inherited from Node and EventTarget without a diagnostic', async () => {
		const { doc } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		expect(doc.appendChild()).toBe('native appendChild');
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('should pass through application-defined expando properties without a diagnostic', async () => {
		const { doc } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		doc.myAppState = { answer: 42 };
		expect(doc.myAppState).toEqual({ answer: 42 });
		expect(doc.nonExistentProperty).toBeUndefined();
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('should warn about facade overrides that are not classified as virtualized', () => {
		const doc: any = Object.create({});
		facade.installDocumentFacade(doc as Document, {
			write: { value: () => 'not classified as virtualized' },
		});

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain(`'write'`);
	});

	it('should keep instanceof checks and the constructor working when debug is on', () => {
		class FakeDocument {}
		class FakeHTMLDocument extends FakeDocument {}
		const doc: any = new FakeHTMLDocument();
		facade.installDocumentFacade(doc as Document, { title: { get: () => 'virtual title' } });

		expect(Object.getPrototypeOf(doc)).not.toBe(FakeHTMLDocument.prototype);
		expect(doc instanceof FakeHTMLDocument).toBe(true);
		expect(doc instanceof FakeDocument).toBe(true);
		expect(doc.constructor).toBe(FakeHTMLDocument);
	});

	it('should report unaudited members used in feature detection', async () => {
		const { doc } = createDocumentWithFacade();
		await facade.loadDocumentDiagnostics();

		expect('write' in doc).toBe(true);

		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy.mock.calls[0][0]).toContain(`'document.write'`);
	});

	it('should not splice a diagnostics proxy into the prototype chain when debug is off', async () => {
		debug.setDebugEnabled(false);
		const { doc } = createDocumentWithFacade();

		expect(Object.getPrototypeOf(doc)).toBe(nativePrototype);
		expect(doc.title).toBe('virtual title');
		expect(doc.write()).toBe('native write');

		await facade.loadDocumentDiagnostics();
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it('should restore the original properties and prototype chain when uninstalled', () => {
		const { doc, uninstall } = createDocumentWithFacade();

		expect(doc.title).toBe('virtual title');
		uninstall();
		expect(doc.title).toBe('native title');
		expect(Object.prototype.hasOwnProperty.call(doc, 'title')).toBe(false);
		expect(Object.getPrototypeOf(doc)).toBe(nativePrototype);
	});
});
