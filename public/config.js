/**
 * Runtime configuration placeholder.
 *
 * The production container replaces this file (see docs/DEPLOYMENT.md) so the API base URL can be
 * set per environment *without* rebuilding the Angular bundle:
 *
 *   window.__MEDIADOCK_CONFIG__ = { apiBaseUrl: 'https://mediadock-api.example.com/api' };
 *
 * When unset, the build-time environment value is used (which defaults to the same-origin `/api`
 * path, proxied by the dev server or reverse proxy).
 */
// window.__MEDIADOCK_CONFIG__ = window.__MEDIADOCK_CONFIG__ || {};


/**
 * MediaDock production API configuration
 */
window.__MEDIADOCK_CONFIG__ = {
  apiBaseUrl: 'https://media-downloader-backend-sq7i.onrender.com/api'
};
