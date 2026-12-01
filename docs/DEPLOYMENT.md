# Deployment

MediaDock is two deployables that talk over HTTP:

| Piece | Package | Technology | What it does |
| --- | --- | --- | --- |
| **Web** | repository root | Angular 21 (static build) | SPA. No server-side rendering, no runtime secrets. |
| **API** | `backend/` | Node 20+ / Express 5 | REST + SSE. Runs the media worker **in the same process** (see [Queue model](#queue-model)). |

There is deliberately no third process: the job queue is the in-process driver documented in
[Scaling beyond a single instance](#scaling-beyond-a-single-instance). Everything below is verified
against this repository except where a section is explicitly marked **Unverified**.

---

## 1. Prerequisites

| Requirement | Version | Notes |
| --- | --- | --- |
| Node.js | 20 or 22 LTS | `engines` in both `package.json` files. Node 18 is not supported. |
| FFmpeg + FFprobe | any 4.x+ build | Bundled statically by `@ffmpeg-installer/ffmpeg` and `@ffprobe-installer/ffprobe`, so a system install is optional. |
| yt-dlp | current release | **Optional.** Stream discovery/download for YouTube. Without it the API runs in honest metadata-only mode. |
| Disk | ≥ 1 GB free in `TEMP_DIR` | One concurrent job needs room for its input plus its output. |

`npm run doctor` inside `backend/` prints a readiness report (binaries, versions, free space, and a
per-capability table for every provider) and exits non-zero when a hard requirement is missing. The
table distinguishes *ready* / *partially configured* / *temporarily unavailable* / *not supported* /
*configuration error* for `toolAvailability`, `providerConfiguration`, `formatDiscovery`, `download`,
`processing` and `verification`, so "the binary exists" is never reported as "downloads work".

---

## 2. Local development

```bash
# terminal 1 — API on :8080 (worker runs in-process)
cd backend
cp .env.example .env          # then edit
npm install
npm run doctor                # verifies ffmpeg / ffprobe / disk / providers
npm run dev

# terminal 2 — web on :4200
npm install
npm start                     # ng serve, proxies /api -> http://127.0.0.1:8080
```

`proxy.conf.json` is what makes the SPA's same-origin `/api` calls reach the backend in development.
Nothing in the frontend hardcodes a host.

Verification:

```bash
curl -s http://127.0.0.1:8080/api/health | head -c 400
cd backend && npm test        # 237 backend tests
npm test                      # 163 frontend tests (from the repository root)
```

---

## 3. Environment variables (API)

All variables are validated at startup by `backend/src/config/env.js`. An invalid value aborts the
process with a one-line reason instead of failing later mid-job. The full template is
`backend/.env.example`; the table below covers what actually matters in production.

### Required in production

| Variable | Example | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables production guards (see the last table row). |
| `PORT` | `10000` | Render/Heroku inject this. The server binds `0.0.0.0`. |
| `CORS_ORIGINS` | `https://mediadock.onrender.com` | Comma-separated browser origins allowed to call the API. **Getting this wrong shows up as a CORS error in the browser and a `blocked cross-origin request` log line.** |

### Storage and limits

| Variable | Default | Purpose |
| --- | --- | --- |
| `TEMP_DIR` | `backend/temp` | Where inputs and outputs live. Must be writable and **persistent for the job TTL**, otherwise downloads fail after a restart. |
| `MAX_FILE_SIZE_BYTES` | `536870912` (512 MB) | Per-file ceiling, enforced during download and again before the file is served. |
| `STORAGE_MIN_FREE_BYTES` | `209715200` (200 MB) | Jobs are refused when free space drops below this instead of filling the disk. |
| `JOB_TTL_MS` | `1800000` (30 min) | How long a finished file stays downloadable before the sweeper deletes it. |
| `MAX_JOB_DURATION_MS` | `900000` (15 min) | Hard ceiling per job; the worker aborts and cleans up after this. |
| `JOB_CONCURRENCY` | `2` | Simultaneous jobs. Higher values multiply disk and CPU use. |
| `JOB_MAX_ATTEMPTS` | `2` | Retries for transient provider failures only. |

### Enabling real downloads

Stream discovery and downloading need an operator-installed `yt-dlp`. Two supported paths:

**Docker (recommended, binaries included)**

```bash
docker build -f backend/Dockerfile -t mediadock-api ./backend
docker run --rm -p 8080:8080 \
  -e ENABLE_YTDLP=true \
  -e CORS_ORIGINS=http://localhost:4200 \
  -e TEMP_DIR=/data/temp \
  -v mediadock-temp:/data/temp \
  mediadock-api
```

The image installs `yt-dlp` by default (`--build-arg INSTALL_YTDLP=false` builds a metadata-only
image). **Unverified in this environment**: no Docker daemon was available, so the image was
reviewed but never built here.

**Native / Render Node runtime**

```cmd
cd backend
npm install
pip install --upgrade yt-dlp        :: or download yt-dlp.exe into backend\tools\
set ENABLE_YTDLP=true
set YTDLP_PATH=tools\yt-dlp.exe
npm run doctor
npm start
```

**The engine also needs a JavaScript runtime.** Since yt-dlp 2025.11 the YouTube extractor solves
signature/`n` challenges in JavaScript, and `deno` is the only runtime it enables by default. A
deployment with yt-dlp but no JS runtime still reports itself healthy — the health probe only runs
`yt-dlp --version` — and then fails at inspection time with an empty format list. MediaDock therefore
passes `--js-runtimes node` on every engine call (`YTDLP_JS_RUNTIMES`), and the Docker image verifies
at build time that yt-dlp can actually see that runtime. If you install yt-dlp on a host without Node
on `PATH`, install Node or point `YTDLP_JS_RUNTIMES` at a runtime that exists (`deno`, `bun`,
`quickjs`). The API logs `yt-dlp JavaScript runtimes ready` (or a warning) at boot.

On Render's Node runtime there is no `pip` guarantee, so the blueprint keeps `ENABLE_YTDLP=false`
and the app stays in metadata-only mode unless you deploy the Docker image or add an install step
yourself. That is stated rather than silently assumed.

### Media tooling

| Variable | Default | Purpose |
| --- | --- | --- |
| `FFMPEG_PATH` / `FFPROBE_PATH` | auto-detect | Set when using a system install instead of the bundled static binaries. |
| `FFMPEG_THREADS` | `2` | Thread cap per FFmpeg invocation; keep it low on small instances. |
| `ENABLE_YTDLP` | `false` | Turns on the optional stream engine. Without it the API is honest about being metadata-only. |
| `YTDLP_PATH` | `yt-dlp` | Binary name (PATH lookup) or absolute path. Windows dev: `backend\tools\yt-dlp.exe`; Linux/Render: `/usr/local/bin/yt-dlp` or the bare name. No `.exe` is assumed. |
| `YTDLP_JS_RUNTIMES` | `node` | JavaScript runtimes passed to `yt-dlp --js-runtimes` (comma-separated). Current yt-dlp solves YouTube's player challenges in JavaScript and enables **only `deno`** by default; without a runtime it silently degrades to a JS-less player client that often resolves **no formats at all**. `node` is always present (it runs the API), so it is the default. Set an empty value only to deliberately disable challenge solving. |
| `AUDIO_OUTPUT_FORMATS` | `m4a,mp3` | Which audio deliverables may be offered. Entries the FFmpeg build cannot encode (no `libmp3lame`) are dropped from the catalogue instead of offered and failing. |

### Providers

| Variable | Default | Purpose |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | empty | Optional official YouTube Data API v3 key (server-side only). Without it, YouTube metadata comes from the public oEmbed endpoint and **duration is unavailable** — the UI shows `—` rather than inventing a number. |
| `INSTAGRAM_OEMBED_TOKEN` | empty | Optional official Instagram oEmbed token for post details. Instagram **downloads** run through the same optional engine as YouTube and are limited to public posts and reels — no sign-in, cookies or private endpoints. |
| `ENABLE_FIXTURE_PROVIDER` | `false` | Local test fixtures (`https://fixture.local/...`). **Refused at startup when `NODE_ENV=production`.** |
| `ALLOW_PRIVATE_DESTINATIONS` | `false` | SSRF guard override for LAN sources. **Refused at startup when `NODE_ENV=production`.** |

### Rate limits (requests per minute, per IP)

`RATE_LIMIT_GENERAL=120`, `RATE_LIMIT_INSPECT=30`, `RATE_LIMIT_JOBS=10`, `RATE_LIMIT_DOWNLOAD=60`.
Sets `TRUST_PROXY=1` behind Render's proxy so client IPs are read from `X-Forwarded-For` correctly.

### Logging

`LOG_LEVEL` (`debug|info|warn|error`, default `info`). Logs are single-line JSON with a `requestId`
that is also returned in error envelopes and in the `x-request-id` response header — the fastest way
to trace a user report to a log line.

---

## 4. Deploying to Render

Render is one option; §5b covers the same image on Cloud Run and Fly.io, and explains why a
serverless platform (Vercel) cannot host the download pipeline.

`render.yaml` at the repository root is a blueprint that creates both services. It is written for
Render's **free** tier so nothing is mandatory-paid; the caveats are listed after the table.

| Service | Type | Runtime | Root | Build | Start |
| --- | --- | --- | --- | --- | --- |
| `mediadock-web` | web (static) | static | `/` | `npm ci && npm run build` | — (publish `dist/mediadock/browser`) |
| `mediadock-api` | web | Node | `backend` | `npm ci && npm run doctor` | `npm start` |

Steps:

1. Push this repository to GitHub.
2. Render → **New → Blueprint** → select the repository. Render reads `render.yaml`.
3. Fill the `sync: false` variables: `CORS_ORIGINS` (the static site URL), and optionally
   `YOUTUBE_API_KEY`, `INSTAGRAM_OEMBED_TOKEN`.
4. Deploy the API first, confirm `https://<api-host>/api/health` returns `"status":"ok"`.
5. Set the runtime config for the web service (next section) and redeploy the site.

### Pointing the SPA at the API

The static build defaults to the same-origin `/api` path. When the API lives on another origin,
override it **without rebuilding** using the runtime config file (`public/config.js`, copied to the
deploy output as-is):

```js
// dist/mediadock/browser/config.js  (or a Render "secret file" / redirect rule)
window.__MEDIADOCK_CONFIG__ = { apiBaseUrl: 'https://mediadock-api.onrender.com/api' };
```

Resolution order: `window.__MEDIADOCK_CONFIG__.apiBaseUrl` → build-time `environment.apiBaseUrl` →
`/api`. Trailing slashes are stripped. The Docker image injects this file from an environment
variable at container start (see §5), so the same image can serve any environment.

### Free-tier caveats (read before promising anyone uptime)

| Caveat | Effect | Mitigation |
| --- | --- | --- |
| Free web services **sleep** after ~15 minutes of inactivity | The first request after sleep takes ~30–60 s and may time out in the UI. | Keep the paid instance type, or accept the cold start; the SPA shows the real network error instead of pretending a job started. |
| Free instances have **ephemeral disk** | Files in `TEMP_DIR` disappear on restart/redeploy, so in-flight jobs die and finished files vanish. The worker marks recovered jobs `WORKER_RESTARTED`, so the UI reports it honestly. | Use a persistent disk (paid) mounted at `TEMP_DIR`, or treat files as short-lived. |
| Free instances are **single-instance** and CPU-throttled | Concurrency >1 will queue rather than run in parallel. | Keep `JOB_CONCURRENCY=1` or `2` on free tier. |
| 512 MB RAM | FFmpeg on a large file can OOM. | Keep `MAX_FILE_SIZE_BYTES` low (e.g. 200 MB) on free tier. |
| **No separate worker is possible** | The queue driver is in-process, so an API restart kills running jobs. | See §7. |

### Health checks

Point Render's health check path at `/api/health` (liveness — always 200 when the process is up).
Use `/api/health/ready` for readiness: it returns **503** when FFmpeg, storage or the worker is not
usable, which is what you want a load balancer to see.

---

## 5. Docker

Two images are provided. Neither requires a paid registry.

```bash
# API (also runs the worker in-process)
docker build -f backend/Dockerfile -t mediadock-api ./backend
docker run -p 8080:8080 --env-file backend/.env -v mediadock-temp:/data/temp mediadock-api

# Web (static files served by nginx, /api proxied to the API container)
docker build -t mediadock-web .
docker run -p 8088:80 -e MEDIADOCK_API_BASE_URL=http://localhost:8080/api mediadock-web
```

`MEDIADOCK_API_BASE_URL` is written into `config.js` at container start by
`docker/entrypoint.sh`; the image itself stays environment-agnostic. `docker-compose.yml` wires both
containers together for local use.

> **Unverified:** the Docker images build from the same Node/npm/FFmpeg stack used in this
> repository, but they were not published to or exercised on a remote registry in this workspace.
> The commands above are the intended usage; treat cloud registry hosting as your own step.

---

## 5b. Deploying the API to a container host (Cloud Run / Fly.io)

Render is the default and works; this section is the equivalent path for any host that runs the
`backend/Dockerfile` as a **long-lived container**. Both configs are checked in:

| Host | File | Disk for `TEMP_DIR` |
| --- | --- | --- |
| Fly.io | `backend/fly.toml` | A real volume (`mediadock_data` → `/data`). Best fit: arbitrary output sizes. |
| Cloud Run | `backend/cloudrun-service.yaml` | Memory-backed filesystem. Keep `MAX_FILE_SIZE_BYTES` below the instance memory. |

Two rules apply to **every** host that runs this image, and they are the reason a single instance is
configured everywhere:

1. **CPU must stay allocated outside requests.** The worker keeps downloading after `POST /api/jobs`
   has returned. On Cloud Run that means `run.googleapis.com/cpu-throttling: "false"`; on Fly it means
   `auto_stop_machines = false` with `min_machines_running = 1`. Without this, jobs appear to hang.
2. **Exactly one instance.** `JobStore` and `MemoryQueue` are in process memory, so a load-balanced
   second instance answers a poll or download for a job it has never seen (`404 JOB_NOT_FOUND`). Both
   configs pin `maxScale: 1`. Scaling out requires an external job store; that is a separate change,
   not a config flag.

Checklist after the first deploy:

```bash
# 1. Health + capability report from inside the platform (or your laptop, publicly).
curl -fsS https://<api-host>/api/health | jq '.checks.ytdlp, .checks.ffmpeg'

# 2. Prove the engine can actually resolve a real video, with the diagnostics HTTP never returns.
<platform> exec … -- npm run doctor -- --inspect https://www.youtube.com/watch?v=<id>

# 3. End-to-end: create a job, follow it, download, and verify the bytes are playable.
curl -fsS -X POST https://<api-host>/api/jobs -H 'content-type: application/json' \
  -d '{"url":"<url>","formatId":"<id from inspect>"}'
ffprobe -v error -show_entries format=duration -of default=nw=1 output.mp4
```

Point the frontend at the API with `window.__MEDIADOCK_CONFIG__.apiBaseUrl` (or the nginx
`MEDIADOCK_API_BASE_URL` proxy), and add the exact frontend origin to `CORS_ORIGINS`.

### Vercel and other serverless platforms

Vercel Functions cannot host this API end to end. The limits that block it are not tuning problems:

| Requirement | Serverless limit |
| --- | --- |
| `GET /api/jobs/:id/download` streams the finished file | 4.5 MB request/response body cap — a 720p clip is far larger |
| `JobStore`/`MemoryQueue` are in process memory, worker runs in-process | Stateless, scale-to-zero, many instances: create → poll → download land on different instances |
| Downloads may run `DOWNLOAD_TIMEOUT_MS` (10 min default) | 300 s default cap (800 s on Pro) |
| `yt-dlp` is a Python program plus a JS runtime | Node runtime has no Python; a bundled static binary plus FFmpeg must fit the function size limit |

Running **only** `/api/health` + `/api/media/inspect` on Vercel is technically possible (it is
stateless and short-lived), but it splits the product across two hosts and needs a second base URL in
the frontend, a bundled `yt-dlp`/FFmpeg binary, and CORS for both origins. Use it only as a deliberate
hybrid — never as the whole backend. Full serverless would require Blob storage for output files and
an external job store: a rewrite of the job pipeline, not a deployment change.

---

## 6. Operating it

| Task | Command |
| --- | --- |
| Readiness | `curl -s $API/api/health \| jq .data.checks` |
| Provider capabilities | `curl -s $API/api/health \| jq .data.providers` |
| Run both suites | `cd backend && npm test && cd .. && npm test` |
| Backend-only CI | `cd backend && npm run doctor && npm test` |

Logs worth alerting on: `level":"error"` with `msg":"job failed"` (includes `code` and `jobId`), and
`msg":"storage below minimum"` which precedes job refusals.

**Cleanup expectations.** Every job directory is removed when the job is cancelled, fails, expires
(TTL sweep every `CLEANUP_INTERVAL_MS`), or when the process starts and finds orphans. Deleting a
job through `DELETE /api/jobs/:jobId` removes its files immediately.

---

## 7. Queue model

The shipped driver is `MemoryQueue` (`backend/src/services/jobs/queue.service.js`): bounded
concurrency, cancellation via `AbortController`, graceful drain on `SIGTERM`, and recovery of
interrupted jobs at boot (`WORKER_RESTARTED`).

### Scaling beyond a single instance

To run more than one API replica, or to isolate the worker, you need a queue that is not in-process.
The intended path — deliberately **not shipped half-working** — is:

1. Add a `RedisQueue` implementing the same interface (`enqueue`, `cancel`, `stats`, `drain`).
2. Move the download/processing stages behind that queue (BullMQ job payload = `{ jobId, url, formatId }`).
3. Keep job state in Redis (or Postgres) and shared file storage (S3 or a network volume) so any
   replica can serve `GET /api/jobs/:jobId/download`.
4. Point `GET /api/jobs/:jobId/events` at a shared pub/sub channel instead of local listeners.

`docs/DEPLOYMENT.md` is the contract for that work: the API surface and envelope do not change.

> **Unverified:** Redis/BullMQ is **not** implemented or tested in this repository. Do not advertise
> horizontal scaling until that driver exists — the current deployment is single-instance by design.

---

## 8. Integration status

Honesty table for what has actually been exercised. This is the same data the UI shows on the
platform matrix, derived from `/api/health`.

| Capability | Status | Evidence |
| --- | --- | --- |
| Full pipeline (probe → download/copy → mux → verify → serve) | **Verified** | Fixture provider E2E + 50 integration tests; output validated with FFprobe, served with `Range` support. |
| Cancellation, TTL expiry, cleanup, worker restart recovery | **Verified** | Integration suites in `backend/tests/integration/`. |
| Job creation/inspection validation, rate limits, SSRF guard, error envelope | **Verified** | 187 unit + 50 integration tests. |
| YouTube metadata via public oEmbed | **Verified** against the documented endpoint shape; **live network calls were not possible in this environment** | Provider unit tests use recorded payloads. |
| YouTube stream discovery/download via `yt-dlp` | **Unverified live** | Code paths and failure handling are tested with a fake `yt-dlp`; the sandbox cannot reach youtube.com. Label it unverified until you run one real URL on the deployment. |
| Instagram metadata via oEmbed | **Unverified live** | Requires `INSTAGRAM_OEMBED_TOKEN`. |
| Instagram downloads | **Offered only with the engine enabled** | Public posts and reels resolve through the same operator-installed engine as YouTube. Private, story and members-only content is never accessed; with `ENABLE_YTDLP=false` the API returns `422 UNSUPPORTED_CAPABILITY` with `download:false` and a `limitations` entry. |
| Redis/BullMQ queue, multi-replica scale-out | **Not implemented** | Documented above; single-instance only. |

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `NETWORK_ERROR` in the UI, `status: 0` | API unreachable or `config.js` points at the wrong origin. | Open `$API/api/health` directly; check `window.__MEDIADOCK_CONFIG__` in devtools. |
| CORS error in the browser | `CORS_ORIGINS` does not include the exact origin (scheme + host + port). | Add it; look for `blocked cross-origin request` in API logs. |
| `503` from `/api/health/ready` | FFmpeg/FFprobe missing, storage below `STORAGE_MIN_FREE_BYTES`, or worker unhealthy. | `npm run doctor`; check `checks.ffmpeg`, `checks.storage`, `checks.worker` in `/api/health`. |
| `UNSUPPORTED_CAPABILITY` on inspect | The platform has no authorized download path on this deployment (Instagram), or the engine is off. | Read `data.limitations`; enable `ENABLE_YTDLP` if that is the reason. |
| `RATE_LIMITED` | Per-IP limit hit. | Wait a minute, or raise `RATE_LIMIT_*`. Returns `Retry-After`. |
| `JOB_EXPIRED` (410) | The TTL passed and the sweeper deleted the file. | Start a new job; raise `JOB_TTL_MS` if files must live longer. |
| `WORKER_RESTARTED` | The process restarted mid-job (very common on free tiers / redeploys). | Expected; the UI reports it rather than resuming silently. |
| `STORAGE_FULL` | Free space below the minimum reserve. | Free space in `TEMP_DIR` or lower `STORAGE_MIN_FREE_BYTES`. |
| `FFMPEG_FAILED` with `details.stage` | Input was corrupt or unsupported. | Reproduce with the same URL; the stage tells you whether it was probe, mux or verify. |
| `ENGINE_UNAVAILABLE` (`details.osCode` = `ENOENT`) | The engine stopped being runnable after startup: wrong `YTDLP_PATH`, a moved/replaced binary, or PATH differences between the shell that started the API and the job. | Run `<YTDLP_PATH> --version` in the *same* shell, then restart the API so the probe re-runs. |
| `ENGINE_UNAVAILABLE` (`EPERM` / `EACCES`) | The OS refused to start the process — commonly antivirus/EDR on Windows, or a `TEMP_DIR` on a synced/network drive. | Allow the binary, or point `TEMP_DIR` at a plain local path such as `D:\mediadock-temp`. MediaDock retries once from the default directory before giving up. |
| `ENGINE_CONFIGURATION` | `YTDLP_PATH` points at a `.cmd`/`.bat` shim, which cannot be launched without a shell (MediaDock never builds shell strings). | Point `YTDLP_PATH` at `yt-dlp.exe` (pip/scoop/standalone) instead. |
| Inspect returns `formats: []` / `downloadable: false` and the limitation starts with `Stream discovery failed:` | The engine ran and failed. The user-facing text is the classified reason; the real cause is in the API log line `yt-dlp exited non-zero` (`exitCode`, `durationMs`, `findings`, `stderrTail`, full `argv`). | Reproduce with `npm run doctor -- --inspect <url>` in the deployed container — it prints the same diagnostics without needing a browser. |
| `findings: ["js-runtime-missing"]` in that log line / `PROVIDER_JS_RUNTIME` | yt-dlp has no JavaScript runtime, so it cannot solve YouTube's player challenges (it warns `No supported JavaScript runtime could be found`). | Install Node/deno, or set `YTDLP_JS_RUNTIMES` to a runtime that exists. The Docker image already does this and fails the build if it cannot. |
| `findings: ["rate-limited"]` / `PROVIDER_RATE_LIMITED` | YouTube is throttling this server's IP (datacenter IPs are common victims). | Wait and retry; nothing to fix in code. MediaDock caches the failure for ~15 s so a retry storm does not make it worse. |
| `PROVIDER_NO_FORMATS` with no findings | The extractor genuinely resolved no streams (removed media, unsupported live format, or an engine too old for the platform). | Check the URL in a browser; upgrade yt-dlp with `pip3 install -U yt-dlp`. |
| `INTERNAL_ERROR` with `details.stage` | An unexpected internal failure — the API log line `job failed` now carries `cause`, `causeName` and the first stack frames. | Read that log line; it names the failing stage and the original error. Please include it in a bug report. |
| `STORAGE_UNAVAILABLE` right after starting a job | The job directory could not be created or measured (permissions, locked folder, antivirus, full volume). | Check `TEMP_DIR` is writable by the user running the API; the log line `job directory could not be prepared` includes the OS code and stack. |
| Progress stalls at "polling the API" | The browser dropped the SSE stream behind a proxy. | Harmless fallback; check for proxies buffering `text/event-stream`. |
| Blank page after deploy | Assets loaded from `/` but the app is served under a sub-path, or `config.js` is cached. | Set `<base href>` in `public/` or use `--base-href`; bust the cache with a version query. |
