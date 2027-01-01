import { Component, CUSTOM_ELEMENTS_SCHEMA, input, signal } from '@angular/core';

/**
 * A host page that embeds a fragment: the instance that the gateway pierces into the page,
 * and a second instance of the same fragment that the browser fetches when it's added to the page.
 */
@Component({
	selector: 'app-fragment-page',
	// <web-fragment> is a custom element that initializeWebFragments() defines in the browser
	schemas: [CUSTOM_ELEMENTS_SCHEMA],
	template: `
		<h1>{{ title() }}</h1>
		<p>The host's own state still works next to the fragments:</p>
		<button (click)="hostCount.set(hostCount() + 1)">host count is {{ hostCount() }}</button>

		<section class="fragments">
			<!--
				The fragment-id attributes are static: <web-fragment> reads fragment-id when it's inserted into the document,
				and Angular sets bound attributes, such as [attr.fragment-id], only after it inserted the element.
				See https://github.com/web-fragments/web-fragments/issues/395.
			-->
			<div>
				<h2>Pierced fragment</h2>
				@switch (fragmentId()) {
					@case ('angular-v21') {
						<web-fragment fragment-id="dev.web-fragments.samples.angular-v21" />
					}
					@case ('angular-v20') {
						<web-fragment fragment-id="dev.web-fragments.samples.angular-v20" />
					}
				}
			</div>
			<div>
				<h2>Fetched fragment</h2>
				<button (click)="showSecond.set(!showSecond())">Toggle host</button>
				@if (showSecond()) {
					@switch (fragmentId()) {
						@case ('angular-v21') {
							<web-fragment fragment-id="dev.web-fragments.samples.angular-v21-no-piercing" />
						}
						@case ('angular-v20') {
							<web-fragment fragment-id="dev.web-fragments.samples.angular-v20-no-piercing" />
						}
					}
				}
			</div>
		</section>
	`,
	styles: `
		.fragments {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
			gap: 2rem;
			margin-top: 1rem;
		}
	`,
})
export class FragmentPage {
	/** Set from the route's data */
	readonly fragmentId = input.required<string>();
	readonly title = input.required<string>();

	protected readonly hostCount = signal(0);
	protected readonly showSecond = signal(false);
}
