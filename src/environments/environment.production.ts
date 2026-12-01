/**
 * Production build configuration.
 *
 * `apiBaseUrl` can still be overridden at runtime without a rebuild via public/config.js
 * (window.__MEDIADOCK_CONFIG__.apiBaseUrl) — useful on Render where the API lives on a
 * different origin than the static site.
 */
export const environment = {
  production: true,
  apiBaseUrl: '/api',
  appName: 'MediaDock',
  version: '2.0.0',
} as const;
