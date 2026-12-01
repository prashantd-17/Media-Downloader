/**
 * Default environment (used when no build configuration is selected).
 * `apiBaseUrl` is a path, not a host: the Angular dev server proxies `/api` to the backend and
 * production deployments reverse-proxy the same path. No `localhost` literals anywhere in the app.
 */
export const environment = {
  production: false,
  apiBaseUrl: '/api',
  appName: 'MediaDock',
  version: '2.0.0',
} as const;
