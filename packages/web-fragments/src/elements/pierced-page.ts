/**
 * What the elements know about a pierced fragment whose html hasn't reached the browser yet.
 *
 * An app shell can start Web Fragments while its page is still loading, for example from an async script. A pierced
 * fragment comes late in the page, so the elements must not take one that is on its way for one that isn't there: they
 * would request the fragment a second time, and could run it twice.
 */

/**
 * The attribute with the fragment-id that the gateway adds to its `<style>` at the start of the `<head>` of a page into
 * which it pierces a fragment, see middleware/web.ts. An older gateway doesn't add it.
 */
const PIERCED_ATTRIBUTE = 'data-wf-pierced';

/** How often to look for html that is on its way, in milliseconds. */
const INTERVAL = 20;

/** Whether the gateway pierces this fragment into the page. */
export function isPiercedIntoPage(fragmentId: string): boolean {
	return document.querySelector(`style[${PIERCED_ATTRIBUTE}]`)?.getAttribute(PIERCED_ATTRIBUTE) === fragmentId;
}

/** Whether the parser can still add html to the page. */
export function isPageArriving(): boolean {
	return document.readyState === 'loading';
}

/**
 * Resolves once the condition is false. It should include `isPageArriving()`, so that it can't be true for good.
 *
 * Nothing tells us when the parser attaches a declarative shadow root, so we have to look. It's usually there in the next
 * task, because the gateway sends it together with its element.
 */
export async function waitWhile(condition: () => boolean): Promise<void> {
	for (let delay = 0; condition(); delay = INTERVAL) await new Promise((resolve) => setTimeout(resolve, delay));
}
