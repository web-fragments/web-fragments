import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
	selector: 'app-home',
	imports: [RouterLink],
	template: `
		<h1>Angular micro-frontends with Web Fragments</h1>
		<p>
			This host app runs the latest Angular. Each page below embeds another Angular app, built and served on its own, as
			a web fragment:
		</p>
		<ul>
			<li>
				<a routerLink="/angular-v21-page">Angular 21</a>: zoneless, rendered on the server and hydrated in the browser
			</li>
			<li><a routerLink="/angular-v20-page">Angular 20</a>: Zone.js, rendered in the browser</li>
		</ul>
		<p>
			A hard navigation to a fragment's page gets the fragment pierced into the HTML by the gateway. A navigation inside
			this app loads the fragment in the browser.
		</p>
	`,
})
export class HomePage {}
