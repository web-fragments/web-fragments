import { Component, input } from '@angular/core';

/**
 * A counter that the counter page loads in a @defer block, so it's built into its own lazily loaded chunk.
 */
@Component({
	selector: 'app-deferred-counter',
	template: `
		<h4>Deferred counter ({{ trigger() }})</h4>
		<div class="deferred-counter">
			<button (click)="count = count - 1">-</button>
			<span>{{ count }}</span>
			<button (click)="count = count + 1">+</button>
		</div>
	`,
	styles: `
		.deferred-counter {
			display: flex;
			gap: 1rem;
			align-items: center;
		}
	`,
})
export class DeferredCounter {
	/** The @defer trigger that loaded this counter */
	readonly trigger = input.required<string>();

	// A plain field, like the main counter: its view updates through Zone.js
	protected count = 0;
}
