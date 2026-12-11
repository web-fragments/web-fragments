import { bootstrapApplication } from '@angular/platform-browser';
import { initializeWebFragments } from 'web-fragments';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// Defines <web-fragment> before Angular hydrates the page, so the fragments that the gateway pierced into it
// are claimed by their <web-fragment> elements right away
initializeWebFragments();

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
