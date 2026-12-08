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
		const host = new WebFragmentHost();
		host.getAttribute = (name: string) => (name === 'fragment-id' ? fragmentId : null);
		return host;
	}

	test('aborts the fragment listeners before removing the iframe', async () => {
		order.length = 0;
		calls.length = 0;

		const host = createHost('frag-1');
		await host.connectedCallback();

		expect(calls).toHaveLength(1);
		expect(calls[0].src).toBe('/host?x=1');
		expect(calls[0].options.bound).toBe(true);
		expect(calls[0].options.wfDocumentElement).toBe(wfDocumentElement);

		await host.disconnectedCallback();

		expect(order).toEqual(['abort', 'remove']);

		await host.disconnectedCallback();

		expect(order).toEqual(['abort', 'remove']);
	});

	test('does not abort or remove the iframe while portaling', async () => {
		order.length = 0;

		const host = createHost('frag-2');
		await host.connectedCallback();
		host.isPortaling = true;

		await host.disconnectedCallback();

		expect(order).toEqual([]);
		expect(host.isPortaling).toBe(false);
	});
});
