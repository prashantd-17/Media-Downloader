# MediaDock

A media utility workspace: paste a link, see exactly what the source exposes, choose a real format,
and let a server-side pipeline download, mux and verify it — with live progress, cancellation and
automatic cleanup.

<p align="center">
  <em>Your media. Your format. Your control.</em>
</p>

MediaDock is deliberately boring about what it cannot do. It does not bypass DRM, paywalls or
authentication, it does not scrape undocumented endpoints, and it never invents a resolution, a file
size or a download link. When a platform (notably Instagram) exposes no authorized way to obtain
media streams, the interface says so and disables the action.

---

## Stack

| Layer | Choice |
| --- | --- |
| Web | Angular 21, standalone components, zoneless change detection, signals, reactive forms, RxJS, hand-written SCSS design tokens, inline SVG icon set. |
| API | Node 20+, Express 5, Zod validation, structured JSON logging, `express-rate-limit`, SSRF guard, per-job hashed capability tokens. |
| Media | FFmpeg / FFprobe (`@ffmpeg-installer` + `@ffprobe-installer`, system install supported), optional `yt-dlp` stream engine. |
| Jobs | In-process queue with bounded concurrency, `AbortController` cancellation, heartbeats, timeouts, TTL sweeper, crash recovery. |
| Tests | `node:test` (187 unit + 50 integration) and Vitest + Angular TestBed (163 tests). |

```
browser ──HTTP──► Angular SPA ──/api──► Express API ──► provider adapter ──► ffmpeg/ffprobe ──► temp dir
                                   │                                             │
                                   └──── SSE /api/jobs/:id/events ◄── job state ──┘
```

The SPA never talks to a provider directly and never computes progress: every number on screen comes
from the API.

---

## Quick start

```bash
# API on :8080 (worker runs in-process)
cd backend
cp .env.example .env
npm install
npm run doctor      # checks ffmpeg, ffprobe, disk space and provider capabilities
npm run dev

# Web on :4200 (proxies /api to :8080)
cd ..
npm install
npm start
```

Open <http://localhost:4200>.

Without `ENABLE_YTDLP=true` the API runs in **metadata-only** mode: inspection works for what the
platform exposes publicly, and the interface states that processing is unavailable instead of
pretending. That is the default, on purpose.

---

## API

Full contract with request/response bodies and error codes: [`docs/API.md`](docs/API.md).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness + capability report (drives the whole UI) |
| `GET` | `/api/health/ready` | Readiness (503 when FFmpeg/storage/worker is unusable) |
| `POST` | `/api/media/inspect` | Metadata + formats + audio options + capabilities |
| `POST` | `/api/jobs` | Create a job (`202` + per-job capability token) |
| `GET` | `/api/jobs/:jobId` | Current job state |
| `GET` | `/api/jobs/:jobId/events` | SSE progress (`event: state`, 15 s heartbeats) |
| `GET` | `/api/jobs/:jobId/download` | Finished file, `Range`/`206` supported |
| `DELETE` | `/api/jobs/:jobId` | Cancel a job and delete its files |

Every response is `{ success, data }` or `{ success, error: { code, message, details, requestId } }`.

---

## What is implemented

| Feature | Status | How it is verified |
| --- | --- | --- |
| URL validation, platform detection, SSRF guard | ✅ | Unit tests (incl. private-IP and look-alike-domain cases) |
| Provider adapter interface + capability reporting | ✅ | Integration tests; UI reads `/api/health` |
| Metadata inspection (oEmbed / local ffprobe) | ✅ | Integration tests with stubbed HTTP; live network **unverified** here |
| Format catalogue with honest `downloadable` flags | ✅ | Integration tests assert `null` instead of fabricated values |
| Instagram honesty path | ✅ (no downloads) | `422 UNSUPPORTED_CAPABILITY`, `download:false` asserted |
| Job queue, concurrency limits, saturation | ✅ | 5 concurrent jobs against `concurrency: 2` |
| Lifecycle `queued → … → completed/failed/cancelled` | ✅ | Lifecycle integration suite |
| FFmpeg mux / audio extraction + FFprobe verification | ✅ | Output inspected with FFprobe; junk input fails cleanly |
| SSE progress with polling fallback | ✅ | Backend SSE test + frontend `JobService` specs |
| Cancellation, TTL expiry, orphan cleanup, crash recovery | ✅ | Integration suites; `WORKER_RESTARTED`, `JOB_EXPIRED` |
| Range requests / 206 for players | ✅ | Integration test asserts `Content-Range` |
| Rate limiting, structured errors, request ids | ✅ | Contract suite |
| Responsive premium UI, dark/light, a11y landmarks | ✅ | 163 component/service specs in jsdom |
| Docker images + Render blueprint | ✅ authored | Not exercised on a cloud registry — see `docs/DEPLOYMENT.md` |
| Redis/BullMQ queue, multi-replica scale-out | ⛔ not implemented | Documented as the scale-out path; single instance by design |
| Real YouTube stream download | ⚠️ unverified | Code paths tested with a fake `yt-dlp`; this environment cannot reach youtube.com |
| Instagram downloads | ⛔ not offered | No authorized API exists; the UI says so |

Legend: ✅ implemented and tested in this repository · ⚠️ implemented, live third-party call not
exercised here · ⛔ intentionally absent.

---

## Testing

```bash
cd backend && npm test     # 237 tests: unit + integration (fixtures, fake yt-dlp, stub provider)
npm test                   # 163 tests: Vitest + Angular TestBed in jsdom
npx ng build               # production build, budget-checked (400 kB initial / 700 kB max)
```

Integration tests boot the real Express app against a real temp directory and real FFmpeg, with a
local HTTP fixture provider standing in for a platform. They cover the failure modes that matter:
FFmpeg missing, FFmpeg failure, storage unavailable, worker restart, cancellation mid-download,
expiry, concurrency saturation, bad tokens and cleanup.

---

## Deployment

[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) covers environment variables, Render (`render.yaml`),
Docker (`Dockerfile`, `backend/Dockerfile`, `docker-compose.yml`), the runtime `config.js` override,
free-tier caveats (sleep, ephemeral disk) and troubleshooting.

Nothing in the default configuration requires paid infrastructure. Free tiers sleep and lose disk on
restart — the API reports those outcomes (`WORKER_RESTARTED`, `JOB_EXPIRED`) instead of hiding them.

---

## Responsible use

MediaDock exists for media you own or are authorized to download: your own uploads, openly licensed
material, or content whose licence permits it. It does not circumvent technical protection measures,
and it will not proxy around authentication. Respect the terms of service and the rights of the
people who made the media.

---

## Repository layout

```
backend/           Express API, providers, pipeline, job queue, tests
src/app/           Angular app: core (services), shared (UI primitives), features (screens)
src/styles.scss    Design tokens — the single source of the visual language
docs/              AUDIT.md (rebuild rationale), API.md, DEPLOYMENT.md, COMPLETION-REPORT.md
docker/            nginx config + runtime config entrypoint
```
