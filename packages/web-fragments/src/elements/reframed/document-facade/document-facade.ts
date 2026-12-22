import { documentMemberClassification } from './document-member-classification';
import { isDebugEnabled } from '../../debug';

/**
 * A facade override for a single Document member, mirroring the shape of a property descriptor:
 * either an accessor (`get`, optionally with `set`) or a data member (`value`, typically a method). Data members are
 * read-only unless they set `writable`.
 */
export type FacadeOverride =
	| { get: () => unknown; set?: (value: any) => void; value?: never }
	| { value: unknown; writable?: boolean; get?: never; set?: never };

export type FacadeOverrides = Record<string, FacadeOverride>;

/**
 * Members inherited by Document from these interfaces always pass through to the iframe document silently.
 * DOM tree traversal and event dispatch are virtualized at other layers (see `main-patches.ts` and the event
 * system patches in `iframe-patches.ts`).
 */
const inheritedInterfaces = new Set(['Node', 'EventTarget']);

/** Spec-defined Document members that are neither classified nor inherited; set once the manifest has loaded. */
let unauditedDocumentMembers: Set<string> | undefined;
let unauditedDocumentMembersLoading: Promise<void> | undefined;
/** Members accessed before the manifest finished loading; checked as soon as it arrives. */
const accessedBeforeManifestLoaded = new Set<string>();
/** Members already reported, so that each one is reported once per page rather than once per access. */
const reportedMembers = new Set<string>();

function reportIfUnaudited(member: string) {
	if (reportedMembers.has(member) || !unauditedDocumentMembers!.has(member)) {
		return;
	}
	reportedMembers.add(member);
	console.warn(
		`WebFragments: a fragment accessed 'document.${member}', which has not been audited for reframed fragment contexts yet and falls through to the fragment's hidden iframe document.\n` +
			`If the fragment misbehaves in a way related to this API, please report it at https://github.com/web-fragments/web-fragments/issues`,
	);
}

/**
 * Loads the generated WebIDL manifest of the Document surface.
 *
 * The manifest is only needed for debug diagnostics, so it's loaded on demand from a separate chunk and stays out of
 * the code that every application downloads.
 *
 * @returns a promise that resolves once diagnostics for unaudited members are ready
 */
export function loadDocumentDiagnostics(): Promise<void> {
	unauditedDocumentMembersLoading ??= import('./document-surface.generated').then(({ documentSurface }) => {
		unauditedDocumentMembers = new Set(
			Object.keys(documentSurface).filter(
				(member) => !(member in documentMemberClassification) && !inheritedInterfaces.has(documentSurface[member].from),
			),
		);
		accessedBeforeManifestLoaded.forEach(reportIfUnaudited);
		accessedBeforeManifestLoaded.clear();
	});
	return unauditedDocumentMembersLoading;
}

function noteAccess(member: string) {
	if (unauditedDocumentMembers) {
		reportIfUnaudited(member);
	} else if (!reportedMembers.has(member)) {
		accessedBeforeManifestLoaded.add(member);
	}
}

/**
 * Installs the virtualized Document members on the given iframe document.
 *
 * Each override becomes an own, non-enumerable property of the document, exactly as reframed patched the document
 * before the facade existed. Lookups of virtualized members therefore cost the same as before, and
 * `Object.getOwnPropertyDescriptor(document, 'title')` and `document.hasOwnProperty('title')` behave as they did.
 * Properties are configurable so that the facade can be uninstalled.
 *
 * When debug mode is enabled (see `initializeWebFragments({ debug })`), a diagnostics Proxy is also inserted into the
 * document's prototype chain, above the document and below its original prototype, so that `instanceof` checks keep
 * working. It sees every lookup and `in` check that isn't a virtualized member, and classifies it:
 *
 * - members classified `'native'` pass through to the iframe document's native behavior,
 * - spec-defined Document members that are not classified also pass through, but log a one-time diagnostic so that
 *   unaudited API usage by fragments surfaces during development instead of silently misbehaving,
 * - anything else (members inherited from Node and EventTarget, application-defined expandos, symbols) passes through
 *   silently.
 *
 * Without debug mode no Proxy is installed, so the facade adds no cost to native lookups such as `createElement`.
 *
 * Note that unlike `window` (whose prototype is immutable per the HTML spec), a Document instance has an ordinary,
 * mutable [[Prototype]] slot, so splicing is safe cross-browser.
 *
 * @param iframeDocument the fragment's iframe document to install the facade on
 * @param overrides the virtualized member implementations (see `createDocumentOverrides`)
 * @returns a function that uninstalls the facade, restoring the original properties and prototype chain
 */
export function installDocumentFacade(iframeDocument: Document, overrides: FacadeOverrides): () => void {
	const originalPrototype = Object.getPrototypeOf(iframeDocument);
	const debug = isDebugEnabled();

	if (debug) {
		for (const overriddenMember of Object.keys(overrides)) {
			if (documentMemberClassification[overriddenMember] !== 'virtualized') {
				console.warn(
					`WebFragments: document facade override '${overriddenMember}' is not classified as 'virtualized' in document-member-classification.ts! Please classify it to keep the audit trail consistent.`,
				);
			}
		}
	}

	for (const [member, override] of Object.entries(overrides)) {
		Object.defineProperty(iframeDocument, member, { ...override, configurable: true, enumerable: false });
	}

	if (debug) {
		loadDocumentDiagnostics();

		// The Proxy is an extra link in the prototype chain, between the document and its original prototype, rather than a
		// replacement for that prototype. `instanceof HTMLDocument`, `instanceof Document` and `constructor` then still find
		// the real prototypes, which a Proxy around `HTMLDocument.prototype` would hide.
		const diagnosticsProxy = new Proxy(Object.create(originalPrototype), {
			get(target, property, receiver) {
				if (typeof property === 'string') {
					noteAccess(property);
				}
				return Reflect.get(target, property, receiver);
			},

			set(target, property, value, receiver) {
				if (typeof property === 'string') {
					noteAccess(property);
				}
				return Reflect.set(target, property, value, receiver);
			},

			// feature detection such as `'startViewTransition' in document`
			has(target, property) {
				if (typeof property === 'string') {
					noteAccess(property);
				}
				return Reflect.has(target, property);
			},
		});

		Object.setPrototypeOf(iframeDocument, diagnosticsProxy);
	}

	return function uninstallDocumentFacade() {
		for (const member of Object.keys(overrides)) {
			delete (iframeDocument as any)[member];
		}
		Object.setPrototypeOf(iframeDocument, originalPrototype);
	};
}
