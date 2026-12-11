import { Routes } from '@angular/router';
import { FragmentPage } from './pages/fragment-page';
import { HomePage } from './pages/home';

// Each fragment owns its host route and everything below it, such as /angular-v21-page/details.
// The fragment's own router renders those nested routes, so the host matches them all with one wildcard child route.
const fragmentRoute = (path: string, fragmentId: string, title: string): Routes[number] => ({
	path,
	component: FragmentPage,
	data: { fragmentId, title },
	children: [{ path: '**', children: [] }],
});

export const routes: Routes = [
	{ path: '', component: HomePage },
	fragmentRoute('angular-v21-page', 'angular-v21', 'Angular 21 fragment'),
	fragmentRoute('angular-v20-page', 'angular-v20', 'Angular 20 fragment'),
];
