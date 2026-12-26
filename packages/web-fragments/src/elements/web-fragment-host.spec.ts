import { beforeAll, describe, expect, test, vi } from 'vitest';

const { calls, order } = vi.hoisted(() => ({
	calls: [] as { src: string; options: Record<string, unknown> }[],
	order: [] as string[],
}));

vi.mock('./reframed/reframed', () => ({
	reframed: (src: string, options: Record<string, unknown>) => {
		calls.push({ src, options });
		return {
			iframe: { remove: () => order.push('remove') },
			ready: Promise.resolve(),
			loaded: new Promise(() => {}),
			abort: () => order.push('abort'),
		};
	},
}));

class FakeHTMLElement {
	shadowRoot: unknown = null;
	isConnected = false;

	attachShadow() {
		const root = {
			children: [] as unknown[],
			appendChild(child: unknown) {
				this.children.push(child);
			},
			querySelector() {
				return null;
			},
		};
		this.shadowRoot = root;
		return root;
	}
}

describe('WebFragmentHost teardown', () => {
	let WebFragmentHost: typeof import('./web-fragment-host').WebFragmentHost;
	let wfDocumentElement: unknown;

	beforeAll(async () => {
		wfDocumentElement = { kind: 'wf-document' };
		Object.assign(globalThis, {
			HTMLElement: FakeHTMLElement,
			location: { pathname: '/host', search: '?x=1' },
			document: {
				createElement(tagName: string) {
					if (tagName === 'wf-document') return wfDocumentElement;
					if (tagName === 'style') return { textContent: '' };
					return {};
				},
			},
		});
		({ WebFragmentHost } = await import('./web-fragment-host'));
	});

	function createHost(fragmentId: string) {
		const host = new WebFragmentHost() as InstanceType<typeof WebFragmentHost> & { isConnected: boolean };
		host.getAttribute = (name: string) => (name === 'fragment-id' ? fragmentId : null);
		return host;
	}

	/** What the browser does when the element is inserted into the document. */
	async function connect(host: ReturnType<typeof createHost>) {
		host.isConnected = true;
		await host.connectedCallback();
	}

	/** What the browser does when the element is removed from the document. */
	function disconnect(host: ReturnType<typeof createHost>) {
		host.isConnected = false;
		host.disconnectedCallback();
	}

	/** The code that removed or moved the element is done. */
	const endOfTheCallersCode = () => Promise.resolve();

	test('aborts the fragment listeners before removing the iframe', async () => {
		order.length = 0;
		calls.length = 0;

		const host = createHost('frag-1');
		await connect(host);

		expect(calls).toHaveLength(1);
		expect(calls[0].src).toBe('/host?x=1');
		expect(calls[0].options.bound).toBe(true);
		expect(calls[0].options.wfDocumentElement).toBe(wfDocumentElement);

		disconnect(host);
		// the fragment lives until the code that removed the element is done: that code can insert the element again
		expect(order).toEqual([]);
		await endOfTheCallersCode();

		expect(order).toEqual(['abort', 'remove']);

		disconnect(host);
		await endOfTheCallersCode();

		expect(order).toEqual(['abort', 'remove']);
	});

	test('does not abort or remove the iframe of an element that is moved', async () => {
		order.length = 0;
		calls.length = 0;

		const host = createHost('frag-2');
		await connect(host);

		// a move within the document, with appendChild() or moveBefore(), or into <web-fragment>
		disconnect(host);
		await connect(host);
		await endOfTheCallersCode();

		expect(order).toEqual([]);
		// and the fragment isn't created a second time
		expect(calls).toHaveLength(1);

		disconnect(host);
		await endOfTheCallersCode();

		expect(order).toEqual(['abort', 'remove']);
	});
});
