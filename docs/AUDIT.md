# MediaDock — Audit of the Provided Repository

**Audited commit:** `61d2e3d` (`youtube downloader working`)
**Date:** 2026-12-01
**Scope:** every tracked source file in the supplied ZIP repository (6,651 tracked files, of which 6,615 were `backend/node_modules`).

This is the Phase 1 deliverable. It records what actually existed, what was broken, and what the rebuild must change. Nothing in this document is inferred from the README — every item was verified by reading the file.

---

## 1. Inventory of the original repository

| Area | Files found | Verdict |
| --- | --- | --- |
| Frontend shell | `src/main.ts`, `src/index.html`, `src/app/app.config.ts`, `src/app/app.routes.ts`, `src/app/app.component.ts` | Bootstrappable, but no routing and no layout |
| Frontend feature | `src/app/content-downloader/*` (component + template + CSS + spec) | Single unstructured component, `any`-typed |
| Frontend service | `src/app/video-downloader.service.ts` | Broken: 3 different backends, hardcoded API key |
| Frontend global styles | `src/styles.css` (1 comment line) | No design system at all |
| Backend | `backend/server.js`, `backend/routes/*.js`, `backend/controllers/*.js` | 2 live endpoints out of 4 planned; Instagram fully commented out |
| Backend config | — | None (no `.env`, no `PORT`, no validation) |
| Deployment | — | None (no Dockerfile, no Render config, no CI) |
| Tests | 2 default Angular spec stubs | Both auto-generated, `.spec.ts` for a deleted service; no backend tests |
| Vendored deps | `backend/node_modules` committed to git (66 MB, 6,615 files) | Repository hygiene failure |

---

## 2. Confirmed defects

### 2.1 Frontend ↔ backend contract is broken in three different ways

`src/app/video-downloader.service.ts` contains **three** conflicting base URLs:

```ts
private serverUrl  = 'http://localhost:3001/youtube/thumbnail';
private videoUrl   = 'http://localhost:3001/youtube/download';
private backendUrl = 'http://localhost:3001';
```

…while `src/app/content-downloader/content-downloader.component.ts` calls **port 3000**:

```ts
this.http.get(`http://localhost:3000/api/video-info?...`)
this.http.post('http://localhost:3000/api/fetch-info', ...)
```

…while the backend listens on **port 3000** with a hardcoded literal:

```js
app.listen(3000, () => console.log('Server running on http://localhost:3000'));
```

Additionally:

* `POST /api/fetch-info` **does not exist** on the backend.
* `GET /youtube/video-formats`, `GET /youtube/download`, `GET /youtube/thumbnail` are called by the frontend but **only `/api/video-info` is mounted**. Three of four frontend calls target non-existent routes.
* The service is never injected anywhere (the component injects `HttpClient` directly), so the entire service file is dead code.
* `main.ts` bootstraps `AppComponent`, which imports `ContentDownloaderComponent`; the service has no consumer — proving the "working" commit only exercised the inspect path.

### 2.2 Exposed credential

```ts
private apiKey = 'AIzaSyAZ1H37-neG-t57d4XOgdIRcgRIJ4piQ-8';
```

A live-looking Google API key is committed to the client bundle, alongside a second key in a comment. This is a **credential exposure** and is not fixable by removal alone — **the key must be revoked in Google Cloud Console** (documented in `docs/SECURITY.md`). The rebuilt app never holds platform credentials in the browser.

### 2.3 Instagram was never implemented

`backend/controllers/instagramController.js` and `backend/routes/instagramRoutes.js` are 100 % commented out. The route registration in `server.js` is also commented out. The frontend, however, still offered an "Instagram" option in its `<select>`, i.e. **the UI advertised a platform the backend could not serve at all**.

The commented-out implementation is also the wrong approach: it launched Puppeteer, visited the page, and scraped `document.querySelector('video').src`. That is exactly the undocumented browser-scraping workaround the rebuild must not ship.

### 2.4 No download workflow, no job lifecycle, no FFmpeg

The only real endpoint is:

```js
const output = await youtubedl(videoUrl, { dumpSingleJson: true, ... });
res.status(idle).json(output);   // raw yt-dlp JSON
```

Consequences verified in the code:

* The raw yt-dlp object (including `http_headers`, fragment lists and direct `googlevideo` URLs) is returned **verbatim to the browser**.
* There is no download, no merge, no audio handling, no verification. "Download" in the UI was `window.open(format.url)` — the browser talks **directly to `googlevideo.com`**, bypassing the backend entirely. Nothing verifies that the URL works, that the file is playable, or that the stream contains audio.
* No background processing, no progress, no cancellation, no cleanup.
* `ffmpeg` is not a dependency while `yt-dlp` requires it for any merged/audio format → most 1080p+ selections would fail client-side with no diagnostic.

### 2.5 Error handling hides every real failure

```js
catch (error) {
  console.error('Error fetching video info:', error);
  return res.status(500).json({ message: 'Failed to get video info' });
}
```

Every cause — age restriction, geo block, private video, deleted video, network failure, missing binary — collapses into one opaque `500`. Clients cannot distinguish a user error from a server error, and there is no request correlation ID.

### 2.6 Validation and security gaps

* `req.query.url` is passed straight into a subprocess wrapper — no hostname allowlist, **no SSRF protection** (a caller could pass an internal host and have the server fetch it), no length limit.
* `cors()` is configured with no origin allowlist (wildcard `*`).
* No rate limiting, no request-size limit, no payload schema.
* No `.env.example`, no environment validation; `dotenv` is a dependency but never imported.
* Node.js process has no `unhandledRejection` / `SIGTERM` handling.

### 2.7 Dependency problems

| Package | Problem |
| --- | --- |
| `puppeteer` | ~300 MB Chromium download, used only by the commented-out Instagram scraper. Unused in the live code path. |
| `cheerio` | Declared, never imported anywhere. |
| `axios` | Declared, never imported anywhere. |
| `nodemon` | Listed as a **production** dependency. |
| `youtube-dl-exec` | Wraps and downloads `yt-dlp` at install time; does not pin/verify the binary version at runtime. |
| (`node_modules` in git) | 66 MB of vendored dependency trees committed. |

`backend/package.json` also has `"test": "echo \"Error: no test specified\" && exit 1"` — there is no test suite.

### 2.8 Frontend quality

* One `<div class="container">`, a raw `<input>`, a native `<select>`, an unstyled `<ul>` of formats. No design tokens, no typography scale, no responsive rules, no a11y affordances.
* `videoInfo: any` and `format: any` — no models, no typing, no error state, no loading state.
* `<input required>` inside no `<form>` — the `required` attribute does nothing.
* No `HttpClient` interceptors, no retry/backoff, no duplicate-request protection, no unsubscribe.

### 2.9 Build configuration

* `.gitignore` covers `/node_modules` at the root but **not** `backend/node_modules` (hence 6,615 tracked files).
* `environments.ts` at the repository root is a **0-byte file** that nothing imports; `angular.json` has no `fileReplacements`, so the build has no environment concept.
* Project name still `yt-downloader-frontend`, `outputPath: dist/yt-downloader-frontend`; `README.md` is the untouched Angular CLI boilerplate.
* No production budget headroom for a real design system (4 kB per-component style budget).

---

## 3. What was actually working

To be fair to the original code, verified as functional **as written**:

1. `ng build` / `ng serve` on Angular 19.2 (default CLI output).
2. `GET /api/video-info?url=…` returning yt-dlp's `--dump-single-json` payload, **if** the machine could reach YouTube and had `yt-dlp` installed.
3. A single-page input → "Fetch Info" → raw JSON → "Download" (a `window.open` of an expiring `googlevideo` URL).

Everything else in the project README/UI was aspirational.

---

## 4. Rebuild plan derived from the audit

| # | Original defect | Rebuild decision |
| --- | --- | --- |
| 1 | Three conflicting ports | One `API_BASE_URL`; dev uses the Angular dev-server proxy (`/api`), production uses a runtime-configurable base URL. `process.env.PORT` on the server. |
| 2 | Hardcoded port | `PORT` validated at boot with Zod. |
| 3 | Instagram commented out | Real provider with honest capability reporting: metadata via the **official** Instagram oEmbed API when a token is configured; **downloads declared unsupported** because no authorized public media-stream API exists. |
| 4 | No download workflow | Job pipeline: `queued → validating → inspecting → downloading → processing → merging → verifying → completed/failed/cancelled`. |
| 5 | No background processing | In-process queue with concurrency limits, heartbeats, timeouts and TTL cleanup (Redis/BullMQ driver documented as the scale-out path). |
| 6 | No progress | Progress derived only from real measurements (bytes received, `ffmpeg -progress`, yt-dlp progress lines). Never simulated. |
| 7 | No FFmpeg | First-class `ffmpeg.service` (probe, remux, merge, audio extract, verify) with startup availability checks. |
| 8 | Audio ignored | Stream plan distinguishes `video+audio`, `video-only` (honestly labelled) and `audio-only`; merges preserve sync and are verified with FFprobe. |
| 9 | Generic 500s | Typed error taxonomy (`VALIDATION_ERROR`, `UNSUPPORTED_PROVIDER`, `PROCESSING_FAILED`, …) + request IDs + structured logs. |
| 10 | Inconsistent contract | One envelope: `{ success, data }` / `{ success, error }`. |
| 11 | No production config | Zod-validated env, health/readiness, graceful shutdown, Dockerfile, Render blueprint. |
| 12 | Hardcoded API key | Removed. All credentials server-side only. Key must be revoked by the owner. |
| 13 | No tests | Backend: `node:test` suites incl. real FFmpeg media fixtures. Frontend: Vitest + TestBed. E2E: scripted full job run against the fixture provider. |
| 14 | Basic UI | New design system and full editorial layout (Phase 5). |
| — | `node_modules` in git | Removed from the index, ignored. |

The audit is complete; architecture follows in `docs/ARCHITECTURE.md`.
