import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
	selector: 'app-details',
	imports: [RouterLink],
	template: `
		<h3>Details Page</h3>
		<p>A second route of the Angular 21 fragment, reached by the fragment's own router.</p>
		<a routerLink="/angular-v21-page">Back to the counter</a>
	`,
})
export class DetailsPage {}
