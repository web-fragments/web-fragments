import { afterNextRender, Component, HostListener, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DeferredCounter } from './deferred-counter';
import { ViewportCounter } from './viewport-counter';

@Component({
	selector: 'app-counter',
	imports: [RouterLink, DeferredCounter, ViewportCounter],
	template: `
		<h3>Angular 21 Counter</h3>
		<!-- data-hydrated tells the samples' tests that Angular has hydrated the server-rendered counter -->
		<div class="counter" [attr.data-hydrated]="hydrated() ? '' : null">
			<button (click)="decrement()">-</button>
			<span>{{ count }}</span>
			<button (click)="increment()">+</button>
		</div>
		<p class="hint">Press + or - anywhere on the page, too.</p>
		<!--
			The server renders the first @defer block's content, and Angular hydrates it only once it's clicked
			(incremental hydration), replaying the click. The second block renders its placeholder on the server,
			and loads its counter's chunk in the browser once it's visible.
		-->
		<section class="deferred">
			@defer (hydrate on interaction) {
				<app-deferred-counter trigger="hydrate on interaction" />
			}
			@defer (on viewport) {
				<app-viewport-counter trigger="on viewport" />
			} @placeholder {
				<p>The viewport counter loads once it's visible.</p>
			}
		</section>
		<a routerLink="/angular-v21-page/details">Go to details</a>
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
	protected readonly hydrated = signal(false);

	constructor() {
		// runs only in the browser, once Angular has hydrated (or rendered) the page
		afterNextRender(() => this.hydrated.set(true));
	}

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
