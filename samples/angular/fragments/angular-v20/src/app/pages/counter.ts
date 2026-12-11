import { Component, HostListener } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DeferredCounter } from './deferred-counter';
import { ViewportCounter } from './viewport-counter';

@Component({
	selector: 'app-counter',
	imports: [RouterLink, DeferredCounter, ViewportCounter],
	template: `
		<h3>Angular 20 Counter</h3>
		<div class="counter">
			<button (click)="decrement()">-</button>
			<span>{{ count }}</span>
			<button (click)="increment()">+</button>
		</div>
		<p class="hint">Press + or - anywhere on the page, too.</p>
		<!-- Each @defer block loads its counter's chunk from the fragment's deployUrl when its trigger fires -->
		<section class="deferred">
			@defer (on interaction) {
				<app-deferred-counter trigger="on interaction" />
			} @placeholder {
				<button>Load the deferred counter</button>
			}
			@defer (on viewport) {
				<app-viewport-counter trigger="on viewport" />
			} @placeholder {
				<p>The viewport counter loads once it's visible.</p>
			}
		</section>
		<a routerLink="/angular-v20-page/details">Go to details</a>
	`,
	styles: `
		.deferred {
			display: flex;
			flex-direction: column;
			gap: 0.5rem;
			margin-bottom: 1rem;
		}
		.counter {
			display: flex;
			gap: 1rem;
			align-items: center;
			margin: 0.5rem 0 1rem;
		}
	`,
})
export class CounterPage {
	// A plain field, not a signal: the view updates only when Zone.js tells Angular that an event handler ran.
	protected count = 0;

	protected increment() {
		this.count++;
	}

	protected decrement() {
		this.count--;
	}

	// A listener on the fragment's document, which is the host page's document
	@HostListener('document:keydown', ['$event.key'])
	protected onKeydown(key: string) {
		if (key === '+') this.increment();
		if (key === '-') this.decrement();
	}
}
