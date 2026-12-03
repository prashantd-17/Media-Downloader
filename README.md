# MediaDock

A media utility workspace: paste a link, see exactly what the source exposes, choose a real format,
and let a server-side pipeline download, mux and verify it — with live progress, cancellation and
automatic cleanup.

<p align="center">
  <em>Your videos. Ready to save.</em>
</p>

MediaDock is deliberately boring about what it cannot do. It does not bypass DRM, paywalls, logins or
geographic restrictions, it never invents a resolution, a file size or a download link, and it never
reports a file as ready unless the finished file has been probed and proven.

Download capability comes from an operator-installed `yt-dlp` engine, which MediaDock drives but does
not reimplement. With that engine off — the default — the app is an honest, fully working
inspection tool that tells you downloads are switched off instead of failing later.

---

## Stack

| Layer | Choice |
| --- | --- |
| Web | Angular 21, standalone components, zoneless change detection, signals, reactive forms, RxJS, hand-written SCSS design tokens, inline SVG icon set. |
| API | Node 20+, Express 5, Zod validation, structured JSON logging, `express-rate-limit`, SSRF guard, per-job hashed capability tokens. |
| Media | FFmpeg / FFprobe (`@ffmpeg-installer` + `@ffprobe-installer`, system install supported), optional `yt-dlp` stream engine, and a codec/container decision layer (`media-plan`) that never relies on `-strict -2`. |
| Jobs | In-process queue with bounded concurrency, `AbortController` cancellation, heartbeats, timeouts, TTL sweeper, crash recovery. |
| Tests | `node:test` (293 backend unit + integration) and Vitest + Angular TestBed (157 tests). |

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
| Codec-aware containers (Opus → AAC for MP4, VP9/Opus → WebM) | ✅ | Fixture integration: real H.264+Opus file → MP4 whose audio probes as `aac`, video still `h264` |
| Split video+audio merge with explicit `-map` | ✅ | Merge args snapshotted; fixture pipeline merges two streams and verifies both |
| Instagram downloads via the optional engine | ⚠️ implemented, live call unverified | Provider unit tests with a fake engine; image-only posts and carousels handled honestly |
| Job queue, concurrency limits, saturation | ✅ | 5 concurrent jobs against `concurrency: 2` |
| Lifecycle `queued → … → completed/failed/cancelled` | ✅ | Lifecycle integration suite |
| FFmpeg mux / audio extraction + FFprobe verification | ✅ | Output probed for container, video, audio audit; junk input fails cleanly |
| No audio-only intermediate can become a "video" | ✅ | Integration test with a provider that lies → `failed / SOURCE_NO_VIDEO`, zero output files |
| SSE progress with polling fallback | ✅ | Backend SSE test + frontend `JobService` specs |
| Cancellation, TTL expiry, orphan cleanup, crash recovery | ✅ | Integration suites; `WORKER_RESTARTED`, `JOB_EXPIRED` |
| Range requests / 206 for players | ✅ | Integration test asserts `Content-Range` |
| Rate limiting, structured errors, request ids | ✅ | Contract suite |
| Responsive premium UI, dark/light, a11y landmarks | ✅ | 157 component/service specs in jsdom |
| Docker images + Render blueprint | ✅ authored | Not exercised on a cloud registry — see `docs/DEPLOYMENT.md` |
| Redis/BullMQ queue, multi-replica scale-out | ⛔ not implemented | Documented as the scale-out path; single instance by design |
| Real YouTube / Instagram stream download | ⚠️ unverified | Code paths tested end to end with a fake engine and local fixtures; this environment cannot reach the platforms |
| Capability report separated into six dimensions | ✅ | `capabilities.service` unit tests; `npm run doctor` prints the same table |

Legend: ✅ implemented and tested in this repository · ⚠️ implemented, live third-party call not
exercised here · ⛔ intentionally absent.

---

## Bugs fixed in this pass

Three real defects were reported and repaired at the root — not patched over.

### 0. The whole interface, rebuilt around one question: “how do I save this video?”

The previous UI explained the pipeline instead of doing the job: engine state, capability matrices,
a field-reference table and format codes were all on the first screen. The interface now follows one
path — paste → preview → choose → download — and every machine detail moved behind language people
already understand. `docs/UI.md` describes the system; nothing about the API contract changed.

### 1. `yt:270+bestaudio` failed with `FFMPEG_FAILED` (~60 %)

**Cause.** The pipeline stream-copied whatever yt-dlp produced into MP4. YouTube serves Opus audio
(and often VP9 video); MP4 cannot hold Opus, so FFmpeg failed while writing the header.

**Fix.** `backend/src/services/processing/media-plan.js` now decides container and conversion from
the *probed* codecs: video is always stream-copied; audio is copied when the container supports it
and converted **only** when it does not (Opus → AAC for MP4). VP9/AV1 sources go to WebM instead of
being forced into MP4, MP4 outputs get `+faststart`, and audio-only deliverables are handled
separately. `-strict -2` is never emitted (asserted by a unit test).

### 2. Instagram produced a file with audio and `hasVideo:false`

**Cause.** A video format was paired with an audio stream by heuristic, and the download layer
labelled whatever landed on disk as `kind:'video'` — then promoted `files[0]`. An audio-only
intermediate became the "result", and verification rejected it after the fact.

**Fix.** Video and audio are downloaded as separate, individually named streams that carry their
true kind; `findProducedFile` reports every artifact. `#produceOutput` probes the video artifact
before doing any work and fails with `SOURCE_NO_VIDEO` when it has no video stream, so nothing is
produced. Verification still runs and still deletes bad output — it is no longer the first line of
defence.

### 3. `doctor` / `/api/health` said everything was available while downloads failed

**Cause.** Capability booleans were derived from "is the yt-dlp binary present".

**Fix.** `capabilities.service.js` reports six independent dimensions (`toolAvailability`,
`providerConfiguration`, `formatDiscovery`, `download`, `processing`, `verification`) with five
statuses (`ready`, `partially_configured`, `temporarily_unavailable`, `not_supported`,
`configuration_error`). `/api/health` and `npm run doctor` print the same report; the UI renders it.
A metadata-only deployment now says so instead of claiming health.

---

## Testing

```bash
cd backend && npm test     # 285 tests: unit + integration (fixtures, fake yt-dlp, stub provider)
npm test                   # 170 tests: Vitest + Angular TestBed in jsdom
npx ng build               # production build, budget-checked (400 kB initial / 700 kB max)
```

Integration tests boot the real Express app against a real temp directory and **real FFmpeg**, with a
local HTTP fixture provider and local media fixtures (`sample-av.mp4`, `sample-video-only.mp4`,
`sample-audio.m4a`, `sample-h264-opus.mkv`, `sample-vp9-opus.webm`) standing in for a platform. They cover the failure modes that matter:
FFmpeg missing, FFmpeg failure, storage unavailable, worker restart, cancellation mid-download,
expiry, concurrency saturation, bad tokens and cleanup.

---

## Deployment

[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) covers environment variables, Render (`render.yaml`),
Docker (`Dockerfile`, `backend/Dockerfile`, `docker-compose.yml`), container hosts
(`backend/fly.toml`, `backend/cloudrun-service.yaml`), the runtime `config.js` override, free-tier
caveats (sleep, ephemeral disk) and troubleshooting. It also states plainly why a serverless platform
such as Vercel cannot host the download pipeline (4.5 MB response cap, stateless in-memory job store).

**Oracle Cloud (Always Free, ARM64)** is the primary self-hosted target:
[`docs/ORACLE-DEPLOYMENT.md`](docs/ORACLE-DEPLOYMENT.md) is the 24-section runbook (instance, nginx,
TLS, systemd, backups, updates, rollback), with the scripts in [`deploy/oracle/`](deploy/oracle).
Job state is now written to `STATE_DIR/jobs.json`, so queued jobs survive a restart instead of
vanishing; [`docs/ORACLE-MIGRATION-REPORT.md`](docs/ORACLE-MIGRATION-REPORT.md) records exactly what
was verified here and what still needs a real VPS.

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
public/fonts/      Self-hosted Inter (variable, latin subset) — no third-party font request
docs/              UI.md (design system), AUDIT.md (rebuild rationale), API.md, DEPLOYMENT.md, COMPLETION-REPORT.md
docker/            nginx config + runtime config entrypoint
```
