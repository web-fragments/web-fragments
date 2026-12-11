import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';

import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
	providers: [
		provideBrowserGlobalErrorListeners(),
		// withComponentInputBinding() passes the routes' data to FragmentPage's inputs
		provideRouter(routes, withComponentInputBinding()),
		provideClientHydration(withEventReplay()),
	],
};
