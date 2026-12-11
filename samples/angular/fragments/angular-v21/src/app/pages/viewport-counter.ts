import { Component, input } from '@angular/core';

/**
 * Another deferred counter, in its own chunk, so that each @defer block loads its own chunk.
 */
@Component({
	selector: 'app-viewport-counter',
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
export class ViewportCounter {
	/** The @defer trigger that loaded this counter */
	readonly trigger = input.required<string>();

	// A plain field, like the main counter: its view updates through Zone.js
	protected count = 0;
}
