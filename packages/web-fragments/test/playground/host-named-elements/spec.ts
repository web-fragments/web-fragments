import { test, expect, type Page } from '@playwright/test';
const { beforeEach } = test;
import { failOnBrowserErrors, getFragmentContext } from '../playwright.utils';

beforeEach(failOnBrowserErrors);

// The app shell's document answers `document.host` with the element of that name, or with the window of the iframe.
// The patched DOM methods of the host realm must not take it for the host of a shadow root.
for (const element of ['img', 'form', 'iframe', 'embed', 'object']) {
	test(`nodes can be inserted while document.host is an <${element}> of the app shell`, async ({ page }) => {
		await page.goto(`/host-named-elements/#${element}`);
		const fragment = page.locator('web-fragment');

		await expect(fragment.getByText('added by the fragment')).toBeVisible();
		await expect(fragment.locator('h2')).toHaveAttribute('data-script-ran-in', 'wf:test.host-named-elements');

		await page.locator('#add').click();
		await expect(page.locator('#added')).toHaveText('added by the app shell');
		await expect(page.locator('#added-before + #added')).toBeVisible();
	});
}

/** The app shell's realm and the fragment's realm, which each have patched DOM methods. */
async function getRealms(page: Page) {
	await page.goto('/host-named-elements/#form');
	const fragment = page.locator('web-fragment');
	await expect(fragment.getByText('added by the fragment')).toBeVisible();
	return [
		{ realm: 'the app shell', context: page },
		{ realm: 'the fragment', context: await getFragmentContext(fragment) },
	] as const;
}

// A form answers `form.host` with its control of that name, as the document does with its form of that name. A form
// that isn't attached yet is its own root, and must not be taken for a shadow root with a host.
test('a form with a control named host can be built before it is attached', async ({ page }) => {
	for (const { realm, context } of await getRealms(page)) {
		const built = await context.evaluate(() => {
			const form = document.createElement('form');
			form.innerHTML = '<input name="host" value="example.org">';
			const control = (form as unknown as { host: HTMLInputElement }).host;
			const ownerDocumentWhileDetached = form.ownerDocument.nodeType;
			form.appendChild(document.createElement('button'));
			form.insertBefore(document.createElement('label'), control);
			form.append(document.createElement('output'));
			document.body.appendChild(form);
			return {
				host: control.value,
				ownerDocumentWhileDetached,
				ownerDocumentIsTheDocument: form.ownerDocument === document && control.ownerDocument === document,
				children: [...form.children].map((child) => child.localName),
			};
		});
		expect(built, realm).toEqual({
			host: 'example.org',
			ownerDocumentWhileDetached: 9,
			ownerDocumentIsTheDocument: true,
			children: ['label', 'input', 'button', 'output'],
		});
	}
});

// Only a shadow root has a host. Code can set a property of that name on any other document fragment.
for (const host of ['a string', 'an object', 'an element of the document', 'an element inside of itself'] as const) {
	test(`nodes can be inserted into a document fragment whose own property host is ${host}`, async ({ page }) => {
		for (const { realm, context } of await getRealms(page)) {
			const inserted = await context.evaluate((host) => {
				// document.createDocumentFragment() of a fragment returns one of the host realm, the constructor one of its own
				return [document.createDocumentFragment(), new DocumentFragment()].map((documentFragment) => {
					const div = documentFragment.appendChild(document.createElement('div'));
					(documentFragment as unknown as { host: unknown }).host = {
						'a string': 'example.org',
						'an object': { name: 'example.org' },
						'an element of the document': document.body,
						'an element inside of itself': div,
					}[host];

					documentFragment.appendChild(document.createElement('p'));
					documentFragment.insertBefore(document.createElement('h3'), div);
					documentFragment.append(document.createElement('ul'), 'text');
					div.appendChild(document.createElement('span'));
					const ownerDocuments = [div.ownerDocument.nodeType, div.firstChild!.ownerDocument!.nodeType];
					const roots = [
						div.getRootNode() === documentFragment,
						div.getRootNode({ composed: true }) === documentFragment,
					];

					const section = document.body.appendChild(document.createElement('section'));
					section.appendChild(documentFragment);
					const html = section.innerHTML;
					section.remove();
					return { ownerDocuments, roots, html };
				});
			}, host);
			const expected = {
				ownerDocuments: [9, 9],
				roots: [true, true],
				html: '<h3></h3><div><span></span></div><p></p><ul></ul>text',
			};
			expect(inserted, realm).toEqual([expected, expected]);
		}
	});
}
