import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

bootstrapApplication(App, appConfig).catch((error: unknown) => {
  // Last-resort visibility if bootstrap itself fails (e.g. a missing chunk after a deploy).
  console.error('MediaDock failed to start', error);
});
