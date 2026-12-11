import { ApplicationConfig, provideBrowserGlobalErrorListeners, provideZoneChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideClientHydration, withEventReplay, withIncrementalHydration } from '@angular/platform-browser';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
	providers: [
		provideBrowserGlobalErrorListeners(),
		// Angular 21 apps are zoneless by default. This fragment uses Zone.js, like many apps that upgraded from older versions.
		provideZoneChangeDetection({ eventCoalescing: true }),
		provideRouter(routes),
		// withIncrementalHydration() hydrates @defer (hydrate on ...) blocks only when their trigger fires
		provideClientHydration(withEventReplay(), withIncrementalHydration()),
	],
};
