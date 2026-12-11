import { Component, VERSION } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

@Component({
	selector: 'app-root',
	imports: [RouterLink, RouterLinkActive, RouterOutlet],
	template: `
		<header class="app-header">
			<strong>Web Fragments: Angular sample</strong>
			<span class="version">host app: Angular {{ version }}</span>
			<nav aria-label="Fragment navigation">
				<a
					routerLink="/"
					routerLinkActive="active"
					[routerLinkActiveOptions]="{ exact: true }"
					ariaCurrentWhenActive="page"
					>Home</a
				>
				<a routerLink="/angular-v21-page" routerLinkActive="active" ariaCurrentWhenActive="page">Angular 21</a>
				<a routerLink="/angular-v20-page" routerLinkActive="active" ariaCurrentWhenActive="page">Angular 20</a>
			</nav>
		</header>
		<main>
			<router-outlet />
		</main>
	`,
	styles: `
		.app-header {
			display: flex;
			flex-wrap: wrap;
			gap: 1rem;
			align-items: baseline;
			padding: 1rem 2rem;
			background: #1a1a2e;
			color: #fff;
		}
		.version {
			font-size: 0.8rem;
			color: #bbb;
		}
		nav {
			display: flex;
			gap: 1rem;
			margin-left: auto;
		}
		nav a {
			color: #fff;
		}
		nav a.active {
			font-weight: bold;
			text-decoration: none;
		}
		main {
			padding: 1rem 2rem;
		}
	`,
})
export class App {
	protected readonly version = VERSION.full;
}
