# MediaDock — feature completion report

Rebuild target: replace the original YouTube/Instagram downloader (see `docs/AUDIT.md`) with a
production-grade media utility. This report is the honest scorecard: what exists, what was tested,
what was not verifiable in this environment, and what a deployment needs.

Verification snapshot (2026-12-01):

| Suite | Command | Result |
| --- | --- | --- |
| Backend unit + integration | `cd backend && node --test "tests/**/*.test.js"` | **237 / 237 pass** (187 unit, 50 integration) |
| Frontend unit + component | `npx ng test --watch=false` | **163 / 163 pass** across 17 files |
| Production build | `npx ng build` | success, 300.40 kB initial / 84.12 kB transfer, budgets (400 kB / 700 kB) respected |
| Runtime smoke test | API `:8080` + `ng serve :4200` (proxied) | inspect → create job → SSE `completed` → download 35 262 B verified |

---

## 1. Feature status

Legend — ✅ implemented **and** tested in this repo · ⚠️ implemented, live third-party call not
exercisable here · ⛔ intentionally absent.

### Platform and API surface

| Feature | Status | Test result | Limitations | Deployment requirements |
| --- | --- | --- | --- | --- |
| `GET /api/health` capability report | ✅ | Contract suite asserts envelope, providers, checks, limits | Reports reality only; cannot know about a provider outage before it happens | None |
| `GET /api/health/ready` | ✅ | 200 when healthy, 503 with failing checks | Reflects process-local state (single instance) | Point orchestrator readiness probe here |
| `POST /api/media/inspect` | ✅ | 16 contract tests: metadata, formats, audio options, capabilities | Requires the source to expose metadata publicly | `YOUTUBE_API_KEY` / `INSTAGRAM_OEMBED_TOKEN` optional; oEmbed fallback otherwise |
| `POST /api/jobs` (202 + token) | ✅ | Lifecycle suite: queued → running, queue saturation → 429 | One job per client at a time is a UI choice, not an API limit | `JOB_CONCURRENCY` |
| `GET /api/jobs/:jobId` | ✅ | Polling, token auth 400/403/404 | — | — |
| `GET /api/jobs/:jobId/events` (SSE) | ✅ | Stream reaches `completed`; 15 s heartbeats; client polls if dropped | Proxies that buffer `text/event-stream` degrade to polling (UI says so) | Reverse proxy must not buffer `/api/.../events` |
| `GET /api/jobs/:jobId/download` | ✅ | Full file + `Range`/206 asserted with real FFmpeg output | Artifact must still exist (TTL) | Persistent `TEMP_DIR` if files must outlive a restart |
| `DELETE /api/jobs/:jobId` | ✅ | Cancels mid-download, directory removed, `409 JOB_NOT_CANCELLABLE` after finish | Finished files are reclaimed by the TTL sweeper, not by a cancel call | — |
| Consistent envelope + structured errors | ✅ | Every suite asserts `{success, data}` / `{success, error}` | — | — |
| Request ids in logs, responses and errors | ✅ | Contract test matches `x-request-id` | — | `LOG_LEVEL`, log drain |

### Job lifecycle and media pipeline

| Feature | Status | Test result | Limitations | Deployment requirements |
| --- | --- | --- | --- | --- |
| States `queued→validating→inspecting→downloading→processing→merging→verifying→completed` + `failed`/`cancelled` | ✅ | Lifecycle suite observes transitions and `history` | `merging` only appears when a mux is needed | — |
| Real progress only | ✅ | UI spec asserts server percentages are rendered verbatim | Sources that report no byte total show an indeterminate bar | — |
| Cancellation with abort + cleanup | ✅ | Integration test cancels mid-download and checks the directory is gone | In-process queue: cancellation is same-process | — |
| Heartbeats, job timeouts, stuck-job detection | ✅ | Worker health reported in `/api/health`; timeout path covered in failures suite | — | `WORKER_HEARTBEAT_MS`, `MAX_JOB_DURATION_MS` |
| TTL expiry + orphan cleanup | ✅ | `JOB_EXPIRED` (410) and sweeper assertions | Free-tier disk loss looks like expiry to the user | `JOB_TTL_MS`, `CLEANUP_INTERVAL_MS` |
| Crash/restart recovery | ✅ | `WORKER_RESTARTED` marked, not silently resumed | Jobs are failed, not resumed | — |
| FFmpeg mux + FFprobe verification | ✅ | Output validated with FFprobe (container, streams, byte length) | CPU-bound; large files on 512 MB RAM can OOM | FFmpeg present (`npm run doctor`) |
| Audio-only extraction | ✅ | m4a output verified | — | — |
| FFmpeg unavailable / failing input | ✅ | `FFMPEG_UNAVAILABLE` (503), `FFMPEG_FAILED` with `details.stage` | — | Doctor check on boot |
| Storage unavailable / full / oversized file | ✅ | `STORAGE_FULL`, `FILE_TOO_LARGE` (413) | — | `STORAGE_MIN_FREE_BYTES`, `MAX_FILE_SIZE_BYTES` |
| Concurrency limits | ✅ | 5 jobs against `concurrency: 2`; queue saturates at 429 | Single instance only | `JOB_CONCURRENCY` |

### Providers (honesty rules)

| Feature | Status | Test result | Limitations | Deployment requirements |
| --- | --- | --- | --- | --- |
| Provider adapter interface + registry | ✅ | Unit tests per adapter; capabilities surfaced by `/api/health` | — | — |
| YouTube metadata (oEmbed / Data API v3) | ⚠️ | Unit tests with recorded payloads; sandbox has no youtube.com access | Duration absent without `YOUTUBE_API_KEY` → UI shows `—` | Optional API key (server-side) |
| YouTube stream discovery/download (`yt-dlp`) | ⚠️ | Pipeline tested with a fake `yt-dlp` binary; **no live YouTube call attempted** | Requires operator-installed `yt-dlp`; formats may change upstream | `ENABLE_YTDLP=true` + `yt-dlp` on `PATH` |
| Instagram metadata (official oEmbed) | ⚠️ | Unit tests; needs a real token | Public posts only, token required | `INSTAGRAM_OEMBED_TOKEN` |
| Instagram downloads | ⛔ | Integration test asserts `422 UNSUPPORTED_CAPABILITY`, `download:false` | No authorized public API exposes Instagram streams | — |
| DRM / paywall / private content | ⛔ by design | Guard tests reject unsupported content | Never attempted | — |
| No scraping, no undocumented endpoints | ✅ | Only documented oEmbed + operator binary paths exist in the codebase | — | — |
| No fabricated resolutions, sizes or links | ✅ | `null` propagates end-to-end; specs assert `—` instead of invented values | — | — |
| SSRF protection | ✅ | Private/link-local destinations blocked; look-alike hosts rejected | `ALLOW_PRIVATE_DESTINATIONS` is refused in production | — |

### Frontend

| Feature | Status | Test result | Limitations | Deployment requirements |
| --- | --- | --- | --- | --- |
| Angular 21 standalone, zoneless, signals | ✅ | 163 specs boot real components in jsdom | — | Node 20+ to build |
| Design language (graphite / off-white / orange accent, no purple-blue gradients) | ✅ | Tokens in `src/styles.scss`; no gradient/purple literals in the app | Visual QA is subjective; no screenshot baseline | — |
| Nav, hero, platform matrix, preview, format selector, processing panel, how-it-works, FAQ, responsible-use, footer | ✅ | Component specs assert structure and copy | — | — |
| Reactive form + clipboard paste + instant platform detection | ✅ | 13 inspector specs, including clipboard denial | Clipboard API needs a secure context (https/localhost) | Serve over https in production |
| Format selector driven only by server rows | ✅ | Specs prove blocked rows are disabled and unselectable | — | — |
| Processing panel mirrors server state | ✅ | 14 specs: percent, stage track, cancel, retry, verified result | Never advances progress locally | — |
| SSE with polling fallback | ✅ | Job service specs: SSE frames, malformed frames, error → polling, no-EventSource | — | See proxy note above |
| Session resume after reload | ✅ | Restores job from `sessionStorage`, drops stale/expired sessions | Convenience only; storage may be unavailable | — |
| Dark/light theme, a11y landmarks, skip link, live region | ✅ | Shell + navbar specs assert attributes | — | — |
| Errors surfaced as structured toasts, never swallowed | ✅ | Specs assert code + message propagation | — | — |

### Operations / deployment

| Feature | Status | Test result | Limitations | Deployment requirements |
| --- | --- | --- | --- | --- |
| `docs/DEPLOYMENT.md` (env table, Render, Docker, free-tier caveats, troubleshooting) | ✅ | — | — | — |
| `render.yaml` blueprint (API + static site, free plan) | ✅ authored | Not deployed from this environment | Static site needs `public/config.js` edited to point at the API | Render account |
| `Dockerfile` (nginx + runtime config injection), `backend/Dockerfile`, `docker-compose.yml` | ✅ authored | Not built/pushed here (no registry access) | Images not exercised end-to-end | Docker host |
| `npm run doctor` preflight | ✅ | Ran in this environment: FFmpeg, FFprobe, storage, providers | — | — |
| Redis/BullMQ queue, separate worker, multi-replica | ⛔ | — | In-process queue only; horizontal scaling documented as future work | Would need Redis + shared storage |
| Browser-driven E2E (Playwright) | ⛔ | — | Coverage is API-level E2E with fixtures + jsdom component tests; no real-browser run | Would need a browser runner in CI |

---

## 2. Constraints honoured

* No simulated downloads, no fake progress, no hardcoded media URLs or resolutions.
* No DRM bypass, no scraping, no undocumented endpoints, no Puppeteer Instagram scraper (the old
  commented-out code is gone with the old sources).
* No credentials in the client bundle; the old hardcoded Google API keys are removed from the tree —
  **the repository owner should still revoke them upstream**, since they existed in git history.
* Nothing is loaded into memory wholesale: downloads stream to disk and are served with `Range`.
* No secrets logged: the startup log redacts key/token values (`"[redacted]"`).
* No mandatory paid infrastructure; free-tier limitations are documented, not hidden.
* No `node_modules` in the tree; no leftover TODOs in critical paths.
* Every integration claim is labelled verified / unverified / not offered.

## 3. Known gaps (deliberate, and stated in the UI or docs)

1. **Single instance.** The queue is in-process; a redeploy kills running jobs (reported as
   `WORKER_RESTARTED`). Scale-out design is described, not implemented.
2. **Live YouTube/Instagram calls unverified.** The sandbox cannot reach either host; all provider
   logic is tested through recorded/official payload shapes and a fake `yt-dlp`.
3. **No browser E2E.** jsdom component tests plus API-level integration tests cover behaviour, but no
   real-browser or visual-regression run exists.
4. **Static-site config is build-time.** A Render static site must have `public/config.js` set before
   deploy, or you use the Docker image which injects it at runtime.

## 4. Deploy checklist

1. `cd backend && npm ci && npm run doctor` — all checks green.
2. Set `NODE_ENV=production`, `PORT`, `CORS_ORIGINS`, `TEMP_DIR`, `MAX_FILE_SIZE_BYTES`,
   `JOB_CONCURRENCY` (see `docs/DEPLOYMENT.md` §3).
3. Optionally install `yt-dlp` and set `ENABLE_YTDLP=true` to enable stream processing; otherwise the
   UI truthfully reports metadata-only mode.
4. Point the web app at the API (`public/config.js` or `MEDIADOCK_API_BASE_URL` in Docker).
5. Health check `/api/health`, readiness `/api/health/ready`.
6. Run one real job end-to-end on the deployed instance before advertising platform support — this is
   the step that converts ⚠️ rows above into ✅.
