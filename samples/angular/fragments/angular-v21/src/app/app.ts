import { Component, VERSION } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
	selector: 'app-root',
	imports: [RouterOutlet],
	template: `
		<section class="angular-fragment">
			<p class="version">Angular {{ version }}, Zone.js, rendered on the server and hydrated</p>
			<router-outlet />
		</section>
	`,
	styles: `
		.angular-fragment {
			padding: 1rem;
			border: 2px solid #c3002f;
			border-radius: 8px;
			background: #fff5f7;
			color: #333;
			font-family: system-ui, sans-serif;
		}
		.version {
			margin: 0 0 0.5rem;
			font-size: 0.8rem;
			color: #666;
		}
	`,
})
export class App {
	protected readonly version = VERSION.full;
}
