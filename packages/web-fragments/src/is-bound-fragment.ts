/**
 * Whether a `<web-fragment>` or `<web-fragment-host>` element shows a bound fragment, which shares the page's location.
 * An unbound fragment has a location of its own, which starts at the element's `src`.
 *
 * The gateway and the elements both decide this, so this module must stay free of DOM and server APIs.
 * https://github.com/web-fragments/web-fragments/issues/424 plans to replace `src` as the marker.
 */
export function isBoundFragment(element: { getAttribute(name: string): string | null }): boolean {
	return !element.getAttribute('src');
}
