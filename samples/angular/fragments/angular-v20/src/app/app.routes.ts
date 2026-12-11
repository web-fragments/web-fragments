import { Routes } from '@angular/router';
import { CounterPage } from './pages/counter';
import { DetailsPage } from './pages/details';

// The fragment's routes live under the host route that embeds it, /angular-v20-page
export const routes: Routes = [
	{ path: 'angular-v20-page', component: CounterPage },
	{ path: 'angular-v20-page/details', component: DetailsPage },
	{ path: '**', redirectTo: 'angular-v20-page' },
];
