# MediaDock → Oracle Cloud Always Free: audit & compatibility report

**Scope:** the repository as it stands at the merge of PR #7 (`7367eeb`), read file by file.
**Purpose:** Phase 1 + Phase 2 of the migration. Everything below is verified from source, not assumed
from the README. Where this document says "no", it means the repository contains no such code.

**Headline:** MediaDock has **no database, no user accounts and no sessions**. It is one Express
process with an in-memory job store and an in-process worker. That removes about half of the
"database migration" plan from the brief (there is nothing to dump, restore or re-schema) and makes
the Oracle migration primarily an **ARM64 + process-supervision + reverse-proxy** task.

---

## 1. Existing architecture

```
Browser (Angular 21 SPA, static)
   │  fetch  `${apiBaseUrl}/api/...`   ← runtime config: public/config.js
   ▼
Express 5 API  (backend/src/server.js → app.js)
   │
   ├── middleware: securityHeaders → cors → requestContext(ALS) → json(32kb) → rateLimit → routes
   ├── POST /api/media/inspect   → MetadataService → provider (YouTube/Instagram) → yt-dlp --dump-single-json
   ├── POST /api/jobs            → JobService → resolveFormat → JobStore.create → MemoryQueue.enqueue
   ├── GET  /api/jobs/:id        → JobStore (polling)
   ├── GET  /api/jobs/:id/events → Server-Sent Events (JobEvents)
   ├── GET  /api/jobs/:id/download → ranged file stream from TEMP_DIR
   └── Worker (same process): MemoryQueue(concurrency) → DownloadService → yt-dlp → FFmpeg → FFprobe
                                     ↑ CleanupService sweeps expired jobs/orphan dirs every CLEANUP_INTERVAL_MS
```

| Layer | Files | Notes |
| --- | --- | --- |
| Frontend | `src/app/**` (27 components/services), `public/config.js`, `src/environments/*` | Angular 21, standalone components, zoneless; **no auth**, no state library; API base URL resolved at runtime → build-time env → `/api` |
| HTTP | `backend/src/app.js`, `routes/*.js`, `controllers/*.js` | 9 endpoints, response envelope `{ success, data }` / `{ success:false, error:{ code, message, requestId } }` |
| Middleware | `middleware/*.js` | security headers, CORS allow-list, request id + AsyncLocalStorage, JSON limits, `express-rate-limit` (per-IP, in-memory) |
| Domain | `services/media/*.js` | provider registry, YouTube (oEmbed + optional Data API + engine), Instagram (engine + optional oEmbed), format mapping, inspection cache, engine JSON cache |
| Processing | `services/processing/*.js` | yt-dlp wrapper (argv arrays, no shell), FFmpeg/FFprobe wrapper, media-plan (codec/container decisions), file service (disk), cleanup, engine error taxonomy, retry policy |
| Jobs | `services/jobs/*.js` | `JobStore` (in-memory Map), `MemoryQueue` (bounded concurrency + AbortController), `Worker` (heartbeat, restart recovery, cleanup), `JobEvents` (SSE) |
| Config | `config/env.js` (zod), `config/logger.js` (JSON lines) | fails fast on invalid env; secrets redacted in logs |
| Tests | `backend/tests/{unit,integration}` (20 files), `src/**/*.spec.ts` (18 files) | 377 backend, 165 frontend at audit time |

## 2. Existing backend startup process

1. `node src/server.js` → `dotenv/config` → `loadConfig(process.env)` (zod; throws with a secret-free
   message) → `createLogger`.
2. `createContainer(config)` (`src/container.js`): sets the SSRF policy, constructs FFmpeg, Files,
   yt-dlp, stores, queue, worker, providers, services; **probes FFmpeg/FFprobe and storage at boot**
   (a broken deployment fails visibly instead of at request time).
3. `worker.start()` → heartbeat timer, cleanup timer, `recoverStaleJobs()`.
4. `createApp(container)` → `http.createServer(app).listen(PORT, HOST)`.
5. Graceful shutdown on `SIGTERM`/`SIGINT`: stop accepting, `worker.stop()` (aborts running jobs,
   drains queue), 15 s force-exit guard. `uncaughtException` → log + shutdown.

## 3. Existing deployment process on Render

`render.yaml` provisions two free services: `mediadock-api` (Node runtime, `rootDir: backend`,
`npm ci` → `npm start`, health `/api/health`) and `mediadock-web` (static site, `dist/mediadock/browser`).
`PORT` is injected by Render; `TEMP_DIR=/var/tmp/mediadock`; CORS pins the static site origin.
Docker paths exist too (`backend/Dockerfile`, root `Dockerfile`, `docker-compose.yml`) but Render uses
the native runtime, not the image. Docs: `docs/DEPLOYMENT.md` §4.

## 4. Dependencies requiring ARM64 verification

| Dependency | How it is used | ARM64 status | Action |
| --- | --- | --- | --- |
| Node.js 22 (`engines: >=20.11`, image `node:22-bookworm-slim`) | runs the API | **OK** — official arm64 builds exist (NodeSource/Ubuntu `nodejs`) | pin 22 LTS in the install script |
| `express`, `cors`, `dotenv`, `zod`, `express-rate-limit` | pure JS | **OK** | none |
| `@ffmpeg-installer/ffmpeg` (optional) | FFmpeg fallback when `FFMPEG_PATH` is unset | `linux-arm64` **exists but is FFmpeg 4.1 (2018)** — too old for reliable AV1/VP9/MP3 behaviour | **use system FFmpeg** (Ubuntu 6.x, arm64) via `FFMPEG_PATH`; skip optional binaries on ARM64 |
| `@ffprobe-installer/ffprobe` (optional) | FFprobe fallback | `linux-arm64` exists (ffprobe 5.2), same age concern | **use system FFprobe** via `FFPROBE_PATH` |
| `backend/Dockerfile` chmod | `chmod 755 node_modules/@ffprobe-installer/linux-x64/ffprobe` | **BREAKS on arm64** — the directory is `linux-arm64` there | must be made arch-aware |
| `yt-dlp` | stream engine | pip wheel is pure Python → **OK**; the older standalone Linux binary is glibc-x86_64 only | install via `pipx`/`pip --break-system-packages` on arm64 |
| `backend/tools/yt-dlp.exe` | Windows dev convenience, committed (23 MB) | irrelevant on Linux | leave untouched |
| PostgreSQL | **not used** (no driver in the lock file, no `DATABASE_URL`) | n/a | nothing to migrate; see §6 |
| Python | only as yt-dlp's runtime (`python3`) | **OK** | apt `python3` + `python3-pip`/`pipx` |
| `nginx`, `systemd`, `UFW`, `certbot` | new host services | **OK** (Ubuntu arm64 archives) | install via apt |

Lock file check: 89 packages, **zero** database/session/redis/auth packages.

## 5. Existing API endpoints (contracts that must not change)

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| GET | `/api` | none | service banner + endpoint list |
| GET | `/api/health` | none | 200 always (liveness) + honest `status: ok\|degraded\|down` |
| GET | `/api/health/ready` | none | 200/503 readiness |
| POST | `/api/media/inspect` | none (rate-limited 30/min) | metadata + catalogue + `discovery` block |
| POST | `/api/jobs` | none (10/min) | 202 `{ jobId, accessToken }` |
| GET | `/api/jobs/:jobId` | `x-job-token` header | public job projection |
| GET | `/api/jobs/:jobId/events` | `x-job-token` | `text/event-stream` |
| GET | `/api/jobs/:jobId/download` | `x-job-token` (+ `Range`) | file stream, 206 for ranges |
| DELETE | `/api/jobs/:jobId` | `x-job-token` | cancel |

Envelope, error codes (`docs/API.md`) and headers (`x-request-id`, `Retry-After`, `Content-Disposition`,
`Accept-Ranges`, `Content-Range`) are consumed by the frontend — **immutable** for this migration.

## 6. Database configuration

**There is none.** Verified: no `pg`/`prisma`/`knex`/`sequelize` in `backend/package.json` or the lock
file, no `DATABASE_URL` in `config/env.js`, no migrations directory, no SQL anywhere.

* Job state lives in `JobStore` (`Map`) and is **lost on restart by design**; the worker then reports
  `WORKER_RESTARTED` for jobs it can still see and `JOB_NOT_FOUND` for the rest.
* There are no user accounts, so there is nothing to migrate in terms of records.
* Per-job authorisation is a bearer token (`randomBytes(24)`), of which only a SHA-256 hash is stored.

Implication for the brief's Phase 5: **there is no `pg_dump`/`pg_restore` migration to perform on
MediaDock data.** Installing PostgreSQL would add an unused dependency and a second failure mode on a
2-OCPU free instance. What Phase 4 actually needs — jobs surviving a restart — is solved with a small
durable snapshot on disk (§9, item 2), not a database.

## 7. Existing download-processing workflow

1. `POST /api/jobs` → validate URL/format → `MetadataService.resolveFormat` (cache-aware) → FFmpeg
   readiness check → `JobStore.create` (token hash, TTL) → `MemoryQueue.enqueue`.
2. Worker pick-up → `downloading` → `DownloadService` builds a argv array (`-f <selector>`, `-o` into the
   job dir) and runs yt-dlp with progress parsing (`__MEDIADOCK_PROGRESS__`) → `merging` (FFmpeg
   `-c copy` mux or audio transcode) → `verifying` (FFprobe: streams, duration, size) → `completed`
   with `expiresAt`.
3. Progress → `JobEvents.publish` → SSE + polling; `JobStore.update` is the single mutation point.
4. Cleanup → expired jobs deleted after `JOB_TTL_MS`; failed/cancelled deleted immediately; orphan
   directories swept at boot and every `CLEANUP_INTERVAL_MS`.
5. Cancellation → `MemoryQueue.cancel` aborts the `AbortController`, which kills the child processes.

## 8. Potential Oracle Cloud compatibility issues

| # | Issue | Evidence | Severity |
| --- | --- | --- | --- |
| 1 | `backend/Dockerfile` chmods `@ffprobe-installer/linux-x64` | `Dockerfile` line "Fix executable permissions" | **breaks arm64 image build** |
| 2 | Bundled static FFmpeg 4.1 on arm64 is stale | lock file: `@ffmpeg-installer/linux-arm64@4.1.4` | quality/codec bugs → use system FFmpeg |
| 3 | Job state is memory-only | `job.store.js` docstring, `recoverStaleJobs` | restart = lost queue (brief Phase 4 explicitly asks for persistence) |
| 4 | No host supervision shipped | only Render/Docker/Fly/Cloud Run configs exist | VPS needs systemd + restart policy |
| 5 | No reverse proxy/TLS config for a VPS | `docker/nginx.conf` is an SPA image, not a host proxy | SSE + big ranged downloads need care |
| 6 | `public/config.js` hardcodes the Render API URL | `https://media-downloader-backend-sq7i.onrender.com/api` | frontend can't move without editing a committed file |
| 7 | No disk/RAM ceiling on temp usage | `STORAGE_MIN_FREE_BYTES` only guards the floor | a 2-OCPU/200 GB box can be filled |
| 8 | Render free-tier habits (sleep, ephemeral disk) are baked into docs, not code | `render.yaml`, `DEPLOYMENT.md` §4 | VPS actually improves behaviour; no code impact |
| 9 | `TRUST_PROXY=1` assumes one proxy hop | `env.js` default | must match the nginx setup exactly for per-IP rate limits |
| 10 | No log file sink, only stdout | `config/logger.js` | fine with journald; the brief asks for `LOG_DIRECTORY` |

## 9. Required code changes (minimal, each independently verifiable)

1. **ARM64 docker fix** — make the binary chmod arch-aware (or drop the chmod and rely on
   `FFMPEG_PATH`/`FFPROBE_PATH`); keep x64 behaviour identical.
2. **Durable job state (new, opt-in, default on in production)** — atomic JSON snapshot of the job
   store in `STATE_DIR`; `queued` jobs are re-queued at boot, interrupted ones keep the existing
   honest `WORKER_RESTARTED` failure. No database, no new dependency.
3. **Resource guards** — configurable total temp-usage and process-RSS ceilings that refuse *new*
   jobs (503) instead of degrading a running one; defaults disabled, recommended values documented.
4. **Env completeness for a VPS** — `FRONTEND_URL` (feeds `CORS_ORIGINS`), `LOG_DIRECTORY`
   (optional file sink used with logrotate), `STATE_DIR`. Existing variables unchanged.
5. **Host deployment assets** — `deploy/oracle/`: install script, env template, systemd unit,
   nginx site, UFW setup, backup/restore, cleanup, healthcheck, logrotate, update + rollback scripts.
6. **Frontend runtime config** — remove the hardcoded Render URL from `public/config.js`, keep the
   Render value documented for rollback.
7. **Docs** — `docs/ORACLE-DEPLOYMENT.md` (24-item guide), README/DEPLOYMENT pointers.

## 10. Features that must remain untouched (regression checklist)

Angular UI and every component · all 9 endpoints, envelopes, error codes and headers ·
job token auth · `express-rate-limit` scopes · SSE progress · ranged downloads · cancellation ·
yt-dlp argv builder (`--js-runtimes node`, `--extractor-retries`, retry policy) · FFmpeg plan/mux/
transcode/verify · format catalogue and `downloadable` semantics · inspection cache and single-flight ·
engine error taxonomy and diagnostics · cleanup/TTL sweeps · SSRF/URL validation · graceful shutdown ·
Windows local dev (`backend/tools/yt-dlp.exe`, no shell strings) · Render/Fly/Cloud Run configs ·
`docker-compose.yml` local stack · 377 backend + 165 frontend tests.
