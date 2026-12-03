/**
 * MediaDock runtime configuration.
 *
 * This file is copied into the build verbatim and can be replaced at deploy time, so the API host is
 * a deployment concern rather than a build-time constant. Resolution order (see
 * `src/app/core/config/app-config.ts`):
 *
 *   1. `window.__MEDIADOCK_CONFIG__.apiBaseUrl` (this file);
 *   2. the compiled `environment.apiBaseUrl`;
 *   3. the same-origin `/api` path.
 *
 * Default: same-origin `/api`. That works for every deployment shape without editing this file —
 * the Angular dev server proxies `/api` to the backend (proxy.conf.json), the Docker image's nginx
 * proxies it to `MEDIADOCK_API_UPSTREAM`, and the Oracle VPS nginx proxies it to 127.0.0.1:8080.
 *
 * Oracle Cloud (this migration): leave as `/api`. deploy/oracle/10-install-app.sh writes this exact
 * value at deploy time; nothing has to be re-typed.
 *
 * Rollback to Render (frontend on Render, API on Render): replace the object below with the
 * cross-origin form and redeploy — no rebuild of the bundle is needed:
 *
 *   window.__MEDIADOCK_CONFIG__ = {
 *     apiBaseUrl: 'https://media-downloader-backend-sq7i.onrender.com/api'
 *   };
 *
 * The Render backend itself stays deployed and untouched by this migration, so that rollback is a
 * DNS/config switch rather than a re-deploy.
 */
window.__MEDIADOCK_CONFIG__ = {
  apiBaseUrl: '/api'
};
