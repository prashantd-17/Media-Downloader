import { Routes } from '@angular/router';

/**
 * One lazily-loaded workspace route plus a real not-found page.
 * In-page navigation uses fragments, which Angular Router keeps in the URL.
 */
export const routes: Routes = [
  {
    path: '',
    title: 'MediaDock — Your media. Your format. Your control.',
    loadComponent: () => import('./features/home/home.page').then((module) => module.HomePage),
  },
  {
    path: 'not-found',
    title: 'Not found — MediaDock',
    loadComponent: () => import('./features/not-found/not-found.page').then((module) => module.NotFoundPage),
  },
  { path: '**', redirectTo: 'not-found' },
];
