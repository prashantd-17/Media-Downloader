# Oracle Cloud Migration — Deliverables and Verification Report

Branch: `arena/838533d5-media-downloader` · base commit `7367eeb` · app version 2.0.0

This report is deliberately split from the runbook: `docs/ORACLE-DEPLOYMENT.md` tells you how to
deploy, this file says **what was actually executed here** and what was not. Nothing below claims a
cloud deployment: no OCI account, VPS or DNS zone was available in this environment.

---

## 1. Deliverables (14)

| # | Deliverable | Where | Status |
| --- | --- | --- | --- |
| 1 | Full repository audit | `docs/ORACLE-AUDIT.md` §1–§4 | Done |
| 2 | Oracle / ARM64 compatibility report | `docs/ORACLE-AUDIT.md` §5–§7 | Done |
| 3 | Backend migration preserving every route, response and auth rule | working tree (see §3) | Done, contract-tested |
| 4 | Download-engine reliability on ARM64 + restart survival | `job-persistence.js`, `job.store.js`, `worker.js`, `job.service.js`, `backend/Dockerfile` | Done, tested |
| 5 | Database phase | not applicable — the app has no database, users or sessions | Documented, not skipped silently |
| 6 | Deployment automation | `deploy/oracle/*` (12 files: bootstrap, installer, systemd ×3, nginx, env template, logrotate, backup, restore, healthcheck, cleanup, update, TLS) | Done, logic-tested |
| 7 | Security hardening | `docs/ORACLE-DEPLOYMENT.md` §6, §11, §22 + units + UFW | Done, partially exercisable only on a host |
| 8 | Frontend env-based API URL, Render kept for rollback | `public/config.js`, `src/app/core/config/app-config.ts` (unchanged resolution order) | Done, tested |
| 9 | Testing (real workflows, concurrency, restart, cleanup, infra) | this document §2–§4 | Partly blocked (see §5) |
| 10 | 24-section deployment guide with exact commands | `docs/ORACLE-DEPLOYMENT.md` | Done |
| 11 | Cost control, no paid resources | `docs/ORACLE-DEPLOYMENT.md` §3, §23 | Done |
| 12 | Zero-loss rollback with documented cutover | `docs/ORACLE-DEPLOYMENT.md` §21, §24.3; `deploy/oracle/update.sh --rollback`; `deploy/oracle/restore.sh` | Done, partially tested |
| 13 | Honest limitations | `docs/ORACLE-DEPLOYMENT.md` §24.5 | Done |
| 14 | Per-feature PASS / FAIL / NOT TESTED / BLOCKED table + manual steps | this document §4–§6 | Done |

---

## 2. What changed in the backend (and what did not)

**Unchanged — verified by the existing contract suites, not by argument:** all nine endpoints
(`GET /api`, `/api/health`, `/api/health/ready`, `POST /api/media/inspect`, `POST /api/jobs`,
`GET /api/jobs/:id`, `/api/jobs/:id/events`, `/api/jobs/:id/download`, `DELETE /api/jobs/:id`), the
`{success,data}` / `{success:false,error:{code,message,requestId}}` envelopes, `x-job-token` sha256
auth, status codes (202 on create, 206 on Range), rate limits, error codes, provider adapters,
FFmpeg pipeline, audio/container catalogue.

**Added (opt-in, default-compatible):**

| File | Change | Why |
| --- | --- | --- |
| `backend/src/services/jobs/job-persistence.js` (new) | atomic JSON snapshot: tmp + `fsync` + `rename`, `0600`/`0700`, 200 ms debounce, immediate flush on terminal transitions **and on create**, corrupt/unknown-version files quarantined, expired records dropped, `close()` flushes | a VPS restarts (deploy, reboot, OOM) and Render's memory-only store lost every job |
| `backend/src/services/jobs/job.store.js` | `persistence` option, `hydrate()`, `#persist({immediate})` | write-through, no second source of truth |
| `backend/src/services/jobs/worker.js` | `recoverStaleJobs()` spares `queued` jobs when `JOB_RESUME_QUEUED`; `requeuedJobs` in `status()`; new `onStarted` hook | a job that never started is safe to re-queue; one that had started is not |
| `backend/src/services/jobs/job.service.js` | `resumeQueuedJobs()` (idempotent, skips jobs the queue already owns), `#assertResources()` | boot-time recovery + refuse work before the box is starved |
| `backend/src/services/processing/file.service.js` | `totalUsage()` | feeds the temp ceiling |
| `backend/src/services/jobs/queue.service.js` | `has(jobId)` | resume idempotency |
| `backend/src/config/env.js` | `FRONTEND_URL`, `STATE_DIR`, `JOB_STATE_FILE`, `LOG_DIRECTORY`, `JOB_PERSISTENCE`, `JOB_RESUME_QUEUED`, `MAX_TEMP_USAGE_BYTES`, `WORKER_MEMORY_LIMIT_BYTES` | configuration, validated at boot |
| `backend/src/config/logger.js` | optional file sink (`LOG_DIRECTORY`), sink failure disables only the sink | journald already exists, but a JSONL file makes logrotate/retention possible |
| `backend/src/container.js`, `backend/src/server.js` | wire persistence + hydrate, flush on shutdown, `resumeQueuedJobs()` runs from `worker.start()` | one boot sequence for every entrypoint (server, tests, future workers) |
| `backend/Dockerfile` | arch-agnostic chmod of `ffmpeg`/`ffprobe` + ARM64 note | the old hardcoded `linux-x64` path broke arm64 image builds |
| `backend/.env.example`, `.gitignore` | new variables documented; `backend/state/`, `backend/logs/`, `*.corrupt-*` ignored | local dev must not commit state |

Deliberately **not** done: no rewrite, no new dependency, no database, no queue broker, no change to
any response shape, no change to the frontend's design or behaviour.

---

## 3. Test evidence (executed, this environment)

| Suite | Command | Result |
| --- | --- | --- |
| Backend unit + integration | `cd backend && node --test "tests/**/*.test.js"` | **392 / 392 pass, 0 fail** |
| ↳ persistence unit suite (new) | `tests/unit/job-persistence.test.js` | 11 / 11 |
| ↳ restart integration suite (new) | `tests/integration/restart.test.js` | 4 / 4 |
| Frontend unit suite | `npm test` | **165 / 165 pass, 18 files** |
| Production build | `npx ng build --configuration production` | success — initial **297.23 kB raw / 83.18 kB transfer** (unchanged), lazy chunks 122.88 / 5.56 / 1.26 kB |
| VPS-layout smoke (new, script not committed — see note) | `node /tmp/mdsmoke/vps-smoke.mjs` | **18 / 18 checks pass** |
| Production config validation | `loadConfig()` fed the keys of `deploy/oracle/mediadock.env.example` | loads as production, all values resolved; an invalid value is rejected at boot |
| Script syntax | `bash -n` on all 8 scripts | clean |
| Backup round trip | `deploy/oracle/backup.sh` on a live state dir | archive written, verified, manifest correct |
| Cleanup logic | `deploy/oracle/cleanup.sh --dry-run` against a synthetic tree | keeps a live job's dir, flags orphans, leaves young non-job dirs alone |
| Healthcheck | `deploy/oracle/healthcheck.sh` against a running API | reports health/ready/ffmpeg/disk/temp correctly; exits 1 only because the sandbox has no systemd |

The smoke script exercised the real HTTP contract with the deployment's environment layout
(`HOST=127.0.0.1`, `STATE_DIR`, `TEMP_DIR`, `LOG_DIRECTORY`, `JOB_PERSISTENCE`,
`JOB_RESUME_QUEUED`, `JOB_CONCURRENCY=1`), including two `SIGKILL`s:

```
PASS  server starts and answers /api/health          PASS  job survived the restart and settled — status=completed
PASS  inspect returns a format catalogue             PASS  download returns the file — 56169 bytes
PASS  job created (202 Accepted)                     PASS  download supports Range/206 — status=206 len=100
PASS  state snapshot exists on disk                  PASS  download rejects a wrong token — status=400
PASS  snapshot contains the job — status=completed   PASS  file log sink wrote to LOG_DIRECTORY
PASS  server restarts                                PASS  API listened on loopback, not a wildcard
PASS  two jobs accepted back-to-back                 PASS  server restarts again
      job A: failed · job B: completed · resumed-after-restart: 1/2
PASS  no job is left stuck in a non-terminal state   PASS  an interrupted in-flight job is reported honestly (A=failed/WORKER_RESTARTED)
PASS  graceful shutdown left a readable snapshot
```

That last pair is the important one: with two jobs and one worker, killing the process left the
**in-flight** job honestly `failed` (`WORKER_RESTARTED`, no silent retry, no duplicate work) and the
**queued** job was resumed and completed after restart.

---

## 4. Per-feature verification matrix

| Feature / requirement | Result | Evidence |
| --- | --- | --- |
| 9 API routes unchanged in path, method, status | PASS | 392 backend tests incl. `api.contract.test.js` |
| Response envelopes + error codes unchanged | PASS | contract tests |
| `x-job-token` auth (sha256, constant-time compare, 400/403) | PASS | contract + smoke (`status=400` on bad token) |
| Inspect → format catalogue | PASS | smoke + provider tests |
| Job creation returns 202 + id + token | PASS | smoke |
| SSE event stream (`text/event-stream`, no buffering) | PASS (app) / NOT TESTED (through nginx) | app tests assert headers; nginx config reviewed, not run |
| Download with Range/206, wrong-token rejection | PASS | smoke |
| Delete job | PASS | contract tests |
| Per-IP rate limits | PASS | `rate-limiting.test.js` |
| Job state survives `SIGKILL` + restart | PASS | `restart.test.js`, smoke |
| Queued job re-queued at boot | PASS | `restart.test.js` (deterministic seed), smoke (observed 1/2) |
| Interrupted in-flight job reported, not retried | PASS | `restart.test.js`, smoke (`WORKER_RESTARTED`) |
| No duplicate processing after resume | PASS | `resumeQueuedJobs()` skips jobs the queue owns + idempotency test |
| Corrupt / unknown-version snapshot quarantined | PASS | `job-persistence.test.js` |
| Expired records dropped at load | PASS | `job-persistence.test.js` |
| Temp-usage ceiling → `STORAGE_UNAVAILABLE` | PASS | service tests |
| RSS ceiling → `QUEUE_SATURATED` | PASS | service tests |
| Configurable concurrency | PASS | `JOB_CONCURRENCY` honoured (smoke ran with 1) |
| FFmpeg/FFprobe via system binaries (`FFMPEG_PATH`) | PASS (resolution + version probe) / NOT TESTED on arm64 hardware | capability service tests; sandbox has no `/usr/bin/ffmpeg` |
| FFmpeg muxing pipeline (copy + audio m4a/mp3) | PASS | `codec-pipeline.test.js` (56 169 B MP4 produced in the smoke run) |
| yt-dlp present and callable on ARM64 | NOT TESTED (needs a real pipx/venv install on arm64 + network) | documented install path only |
| Real YouTube download from the VPS IP | **BLOCKED** | no VPS/egress IP, and no live platform egress in this environment |
| Real Instagram download from the VPS IP | **BLOCKED** | same |
| Frontend builds and resolves API URL from runtime config | PASS | 165 frontend tests incl. `app-config.spec.ts`; production build |
| `public/config.js` no longer hardcodes Render | PASS | file now `/api`; Render URL kept as a documented rollback line |
| nginx site config (SSE, Range, headers, one server block per name) | NOT TESTED (`nginx -t` not run — nginx absent here) | config reviewed line by line; structural bug (duplicate `server_name`) found and fixed during review |
| systemd unit semantics | NOT TESTED (no systemd in sandbox) | unit reviewed; `systemd-analyze verify` unavailable here |
| Installer/bootstrapper end to end | NOT TESTED | requires root + apt + a real Ubuntu host; `bash -n` clean |
| UFW + OCI Security List | NOT TESTED | requires a cloud instance |
| TLS / certbot / renewal | NOT TESTED | requires a public DNS name |
| Backup / restore | PASS (backup) / NOT TESTED (restore: needs systemd + root) | backup archive verified |
| Cleanup | PASS (dry-run logic) | synthetic tree |
| Healthcheck script | PASS (API/disk/temp) / NOT TESTED (systemd branch) | live API |
| Local Windows/dev workflow still works | PASS (by construction: defaults unchanged, state dir gitignored) | backend runs with no env vars; 392 tests |
| No paid resource provisioned or referenced | PASS | `deploy/oracle/*` uses only apt, NodeSource, pip, certbot |

---

## 5. What could not be verified here, and why (verbatim honesty)

1. **No OCI account, no VPS, no public IP, no DNS zone** → instance creation, Security List, UFW on a
   real host, certbot issuance, and *any* download from the deployment's egress IP are unverified.
2. **No Docker daemon and no arm64 hardware** → the ARM64 image build and the system-FFmpeg path are
   reasoned about and unit-resolved, not executed.
3. **No live platform egress** → the mandatory "real YouTube/Instagram workflow" test was not run. It
   is not skipped in the plan; `docs/ORACLE-DEPLOYMENT.md` §24.4 lists the exact commands the operator
   must run once a host exists.
4. **No systemd/nginx/certbot binaries in this sandbox** → service supervision, proxy behaviour for
   SSE/Range and TLS were reviewed and structurally corrected, not executed.

If a platform (YouTube/Instagram) refuses the VPS's egress IP, **that cannot be fixed in this code**.
The API reports it honestly (`PROVIDER_UNAVAILABLE` / `RATE_LIMITED`) and never fabricates a result.
Options: a different egress, an official provider API key, or accepting the limitation. No proxy
rotation, cookie extraction or bot-check bypass was added, by design.

---

## 6. Exact manual steps still required (you, on your machine/console)

1. **Create the instance** — `docs/ORACLE-DEPLOYMENT.md` §4 (Ubuntu 24.04 aarch64,
   `VM.Standard.A1.Flex`, 2 OCPU / 12 GB, reserve the public IP).
2. **Open 22/80/443 in the VCN Security List** — §5. Do not open 8080.
3. **Harden SSH** — §6 (key-only, no root password login).
4. **Bootstrap** — `sudo bash deploy/oracle/00-bootstrap.sh` (§7).
5. **Install the app** — `sudo bash deploy/oracle/10-install-app.sh <repo-url> main` (§8).
6. **Edit `/etc/mediadock/api.env`** — set `FRONTEND_URL` / `CORS_ORIGINS` to your domain (§9), then
   `sudo systemctl restart mediadock-api`.
7. **Point DNS at the reserved IP**, then `sudo bash deploy/oracle/30-enable-https.sh <domain> <email>` (§12).
8. **Run the live verification** in §24.4, including the restart-during-queue check.
9. **Schedule offsite backups** — `restic`/`rclone` of `/var/backups/mediadock` (§19); the local timer
   alone does not survive losing the instance.
10. **Watch yt-dlp** — `sudo -u mediadock /opt/mediadock/venv/bin/pip install -U yt-dlp` when a
    platform changes (§15). This is the single most likely ongoing maintenance task.
11. **Report back** the results of step 8 so the matrix above can be completed with real VPS evidence.

Rollback at any point before DNS cutover: do nothing — Render is untouched (`render.yaml`, the Render
backend and the documented `config.js` override all remain). After cutover: §24.3.
