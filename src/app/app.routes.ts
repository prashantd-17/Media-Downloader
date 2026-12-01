import { Routes } from '@angular/router';

/**
 * One page that does the whole job, plus the three supporting routes.
 * In-page navigation uses fragments, which the router keeps in the URL.
 */
export const routes: Routes = [
  {
    path: '',
    title: 'MediaDock — Save YouTube and Instagram videos in the quality you want',
    loadComponent: () => import('./features/home/home.page').then((module) => module.HomePage),
  },
  {
    path: 'privacy',
    title: 'Privacy — MediaDock',
    data: { kind: 'privacy' },
    loadComponent: () => import('./features/legal/legal.page').then((module) => module.LegalPage),
  },
  {
    path: 'terms',
    title: 'Terms — MediaDock',
    data: { kind: 'terms' },
    loadComponent: () => import('./features/legal/legal.page').then((module) => module.LegalPage),
  },
  {
    path: 'not-found',
    title: 'Page not found — MediaDock',
    loadComponent: () => import('./features/not-found/not-found.page').then((module) => module.NotFoundPage),
  },
  { path: '**', redirectTo: 'not-found' },
];
