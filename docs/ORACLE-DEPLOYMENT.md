# MediaDock on Oracle Cloud Infrastructure (Always Free, ARM64) — Deployment Guide

Target: **Oracle Cloud Infrastructure "Always Free" — Ampere A1 (ARM64), Ubuntu 22.04/24.04 LTS,
2 OCPU / 12 GB RAM / 200 GB block storage / 10 TB egress per month, cost ₹0**.

This guide is the operational counterpart to `docs/ORACLE-AUDIT.md` (why the migration is safe) and
`docs/ORACLE-MIGRATION-REPORT.md` (what was verified, and what was not). It assumes you have an OCI
account and a domain name; everything else is command-by-command.

> **Honesty note.** The application code, scripts and configuration in this repository were run and
> tested on a sandbox host (Ubuntu ARM64 userspace, same Node/FFmpeg/yt-dlp stack). The **cloud**
> steps — creating an OCI instance, opening Security List ports, issuing a Let's Encrypt certificate
> for a real domain, and downloading from a real public IP — were **not executed**, because no OCI
> account, VPS or DNS zone was available. Those steps are marked `[CONSOLE]` and `⚠ not executed`
> where relevant. Do not treat this document as evidence that a live deployment exists.

---

## 1. What gets deployed, and what changes relative to Render

```
                    ┌──────────────────────────────────────────────────────────┐
   browser ──HTTPS──▶  nginx :443   /            → /var/www/mediadock (Angular bundle)
                    │              /api/*        → 127.0.0.1:8080               │
                    │              /api/jobs/:id/events  (SSE, unbuffered)     │
                    │              /api/jobs/:id/download (Range/206, unbuffered)
                    └──────────────────────────────────────────────────────────┘
                                             │ loopback only
                    ┌────────────────────────▼─────────────────────────────────┐
                    │ systemd: mediadock-api.service  (Node 22, one process)    │
                    │   Express API + in-process queue + media worker           │
                    │   ├── yt-dlp   /opt/mediadock/venv/bin/yt-dlp             │
                    │   ├── ffmpeg   /usr/bin/ffmpeg      (Ubuntu arm64 build)  │
                    │   └── ffprobe  /usr/bin/ffprobe                           │
                    │ state  /var/lib/mediadock/state/jobs.json                 │
                    │ media  /var/lib/mediadock/temp/...                        │
                    └──────────────────────────────────────────────────────────┘
```

What did **not** change: every route, response envelope, auth header, job lifecycle, provider
adapter, FFmpeg pipeline and rate-limit rule. What changed is *who supervises the process* and
*where the state lives*:

| Concern | On Render | On the VPS |
| --- | --- | --- |
| Process supervision | Render runtime | `systemd` (`Restart=always`, `TimeoutStopSec=45`) |
| Public entry point | Render edge proxy | nginx + Let's Encrypt |
| Job state | in-memory, lost on deploy | `jobs.json` snapshot, restored at boot |
| Logs | Render log stream | journald + optional JSONL file + logrotate |
| Media binaries | npm static FFmpeg 4.1 (x64) | system FFmpeg/FFprobe (arm64, current) |
| Resource ceilings | container limits | `MAX_TEMP_USAGE_BYTES`, `WORKER_MEMORY_LIMIT_BYTES` |
| Frontend API URL | hardcoded Render host in `public/config.js` | same-origin `/api` |
| Rollback | Render rollback | Render stays up; `update.sh --rollback` for the VPS |

## 2. Prerequisites

**Cloud**
- An Oracle Cloud account eligible for Always Free (home region must offer Ampere A1 — most do).
- A registered domain you can edit DNS for (an A record is required for TLS). A free
  `*.duckdns.org`-style hostname works too, but a normal domain is simpler for certbot.
- No credit card charges: stay on Always Free shapes and never enable a paid service (see §23).

**Local**
- `ssh`, `scp`, and `git` on your machine.
- The repository URL: `https://github.com/prashantd-17/Media-Downloader.git` (or your fork).

**Decisions you must make before starting**
1. Domain name, e.g. `mediadock.example.com` (API and frontend share one origin — no CORS needed).
2. Whether the instance gets a **reserved public IP** (strongly recommended: without it, a stop/start
   changes the IP and your DNS A record breaks).
3. Whether you want provider API keys (`YOUTUBE_API_KEY`, `INSTAGRAM_OEMBED_TOKEN`). Both are
   optional; without them the app runs in its documented metadata-only modes.

## 3. Capacity planning inside the Always Free envelope

| Always Free allowance | What this deployment uses | Headroom |
| --- | --- | --- |
| 4 OCPU / 24 GB RAM (Ampere A1, shared across the tenancy) | 2 OCPU / 12 GB instance shape (`VM.Standard.A1.Flex`) | keeps half the tenancy allowance for a second instance |
| 200 GB block storage total (boot volumes + block volumes) | 100 GB boot volume (default) | 100 GB |
| 10 TB egress per month | a few MB per downloaded file | effectively unbounded for personal use |
| Public IPv4 | 1 reserved public IP | the tenancy includes the Always Free allowance for it |

Why **2 OCPU / ≤12 GB** and not "the biggest A1 shape":
- FFmpeg muxing is short and single-stream here (`FFMPEG_THREADS=2`); more cores add nothing.
- RAM is dominated by Node (~120 MB) plus one FFmpeg child (~200–400 MB) — 4 GB would work, 12 GB is
  the free ceiling and leaves room for the page cache that keeps `/var/lib` fast.
- Leaving OCPU/RAM unallocated keeps the instance **resizable without rebuilding** and avoids
  accidentally requesting an allocation you would be billed for once the free allowance is exhausted.

Runtime ceilings in `deploy/oracle/mediadock.env.example`:
- `JOB_CONCURRENCY=1` — one extraction at a time. Two simultaneous pulls from one IP is exactly how a
  soft platform rate limit becomes a hard block (§24).
- `MAX_TEMP_USAGE_BYTES=20 GiB` — new jobs are refused with `STORAGE_UNAVAILABLE` before the disk fills.
- `WORKER_MEMORY_LIMIT_BYTES=3 GiB` — new jobs are refused with `QUEUE_SATURATED` before the kernel OOM-kills FFmpeg.

## 4. `[CONSOLE]` Create the instance  ⚠ not executed (no OCI account available)

1. **Compute → Instances → Create instance.**
2. Name: `mediadock-prod`. Compartment: your own.
3. **Image and shape:** *Canonical Ubuntu 24.04* (aarch64). Shape: **Ampere → `VM.Standard.A1.Flex`**,
   **2 OCPUs**, **12 GB** memory. (Ubuntu 22.04 LTS is equally supported by these scripts.)
4. **Networking:** create/choose a VCN with a public subnet; tick **Assign a public IPv4 address**.
   If offered, **reserve** the public IP (otherwise note that a stop/start may change it).
5. **Add SSH keys:** upload your public key (`~/.ssh/id_ed25519.pub`) or paste it. Never enable a
   password login.
6. **Boot volume:** 100 GB (default), "encrypt with Oracle-managed key".
7. Create, then wait for state **Running** and note the public IP.

Verify from your machine:

```bash
ssh -i ~/.ssh/id_ed25519 ubuntu@<PUBLIC_IP> 'uname -m; lsb_release -ds; nproc; free -h | head -2'
# expected: aarch64 / Ubuntu 24.04.x LTS / 2 / ~12Gi total
```

## 5. `[CONSOLE]` Network: VCN Security List, then UFW

OCI has **two independent firewalls**. Both must allow 80/443, otherwise TLS validation fails with a
misleading timeout.

1. **VCN → Security Lists → Default Security List → Add Ingress Rules**

   | Source | IP Protocol | Destination Port | Purpose |
   | --- | --- | --- | --- |
   | `0.0.0.0/0` | TCP | 80 | ACME HTTP-01 + redirect |
   | `0.0.0.0/0` | TCP | 443 | HTTPS |
   | your IP `/32` (or `0.0.0.0/0`) | TCP | 22 | SSH |

   **Do not add 8080.** The API binds `127.0.0.1` and must stay unreachable from the internet; the
   Security List is the second lock on that door.

2. `00-bootstrap.sh` then configures UFW with exactly the same three ports and an explicit
   `ufw deny 8080/tcp`, so a future "helpful" `HOST=0.0.0.0` still cannot expose the API.

**IPv6:** if the subnet has an IPv6 prefix and you want it, add the equivalent rules; otherwise leave
IPv6 closed. nginx listens on both but nothing should answer on v6 until you have a v6 AAAA record.

## 6. SSH hardening (do this before exposing 443)

```bash
ssh -i ~/.ssh/id_ed25519 ubuntu@<PUBLIC_IP>

# key-only authentication, no root password login
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/'        /etc/ssh/sshd_config
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/'       /etc/ssh/sshd_config
sudo sed -i 's/^#\?KbdInteractiveAuthentication.*/KbdInteractiveAuthentication no/' /etc/ssh/sshd_config
sudo sshd -t && sudo systemctl restart ssh

# optional but cheap: brute-force noise reduction
sudo apt-get install -y fail2ban && sudo systemctl enable --now fail2ban
```

Keep your current session open until a **second** SSH connection succeeds with the new settings.

## 7. Bootstrap the host

Copy the deployment directory up (or clone the repo first and run from `/opt/mediadock/app`):

```bash
# On the instance, as ubuntu
sudo bash /opt/mediadock/app/deploy/oracle/00-bootstrap.sh     # after step 8's clone, or via scp
```

`00-bootstrap.sh` performs exactly five things:

1. verifies the architecture is `arm64` (warns on x86_64, fails on nothing);
2. `apt-get install` of: `ffmpeg`, `python3-venv`, `nginx`, `certbot`, `logrotate`, `ufw`, `rsync`,
   `git`, `jq`, `cron` — **no database, ever** (§9 of the audit: this app has none);
3. installs **Node.js 22 LTS** from the NodeSource apt repo (arm64 packages; Ubuntu's own `nodejs` is
   too old for `engines: >=20.11`);
4. creates the `mediadock` system user and the directory layout (§17);
5. configures UFW (22/80/443 allow, 8080 deny) and prints `ufw status verbose`.

It is idempotent — re-running it repairs a partially configured host. It does **not** install the app
and never touches Render.

Verify the media toolchain is the good one:

```bash
ffmpeg -hide_banner -version | head -1        # 5.x/6.x/7.x from Ubuntu, NOT 4.1
ffmpeg -hide_banner -encoders | grep -E ' (aac|libmp3lame) '
node -v                                       # v22.x
```

## 8. Install the application

```bash
sudo bash /opt/mediadock/app/deploy/oracle/10-install-app.sh \
  https://github.com/prashantd-17/Media-Downloader.git main
```

(If `/opt/mediadock/app` does not exist yet, the script clones it; the path above is illustrative —
run it from wherever you placed the repository, e.g. `~/Media-Downloader/deploy/oracle/`.)

What it does, in order:

1. clones / force-updates `/opt/mediadock/app` to the requested ref and prints the short revision;
2. creates `/opt/mediadock/venv` and installs **yt-dlp** there (re-run = upgrade; this is the
   supported way to keep the extractor current);
3. `npm ci --omit=dev` in `backend/`;
4. `npm ci --legacy-peer-deps` + `ng build --configuration production` at the repo root, then
   `rsync`s `dist/mediadock/browser/` to `/var/www/mediadock` and writes `config.js` with
   `apiBaseUrl: '/api'` (same-origin, no hardcoded host);
5. installs the systemd units, logrotate config and the nginx site; creates
   `/etc/mediadock/api.env` from the template **only if it does not exist**;
6. `systemctl restart mediadock-api` + `nginx -t` + `reload`, waits, then prints the health payload.

If the service does not come up, the script dumps the last 40 journal lines and exits non-zero.

## 9. Configuration: `/etc/mediadock/api.env`

Created from `deploy/oracle/mediadock.env.example`, mode `0640 root:mediadock`, read by systemd via
`EnvironmentFile=`. systemd's parser is **not a shell**: no `export`, no `$VARS`, no inline comments.

Edit at minimum:

```bash
sudo nano /etc/mediadock/api.env
#   FRONTEND_URL=https://mediadock.example.com
#   CORS_ORIGINS=https://mediadock.example.com
sudo systemctl restart mediadock-api
```

Variables that matter on a VPS (full list and defaults in `backend/src/config/env.js`):

| Variable | VPS value | Why |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `8080` | API is only reachable through nginx |
| `TRUST_PROXY` | `1` | exactly one proxy hop; too high lets clients spoof `X-Forwarded-For` and dodge rate limits |
| `FRONTEND_URL` | `https://<domain>` | merged into `CORS_ORIGINS` |
| `TEMP_DIR` | `/var/lib/mediadock/temp` | survives deploys, on the big volume |
| `STATE_DIR` / `JOB_STATE_FILE` | `/var/lib/mediadock/state` / `…/jobs.json` | durable job snapshot |
| `LOG_DIRECTORY` | `/var/log/mediadock` | optional JSONL sink for logrotate |
| `JOB_PERSISTENCE` | `true` | survives reboot/deploy |
| `JOB_RESUME_QUEUED` | `true` | re-queue jobs that never started |
| `JOB_CONCURRENCY` | `1` | one extraction at a time (§24) |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `/usr/bin/ffmpeg` / `/usr/bin/ffprobe` | system builds, not the 2018 npm static binary |
| `YTDLP_PATH` | `/opt/mediadock/venv/bin/yt-dlp` | venv install, no PEP 668 conflict |
| `YTDLP_JS_RUNTIMES` | `node` | YouTube player-challenge solver; without it yt-dlp silently returns no formats |
| `MAX_TEMP_USAGE_BYTES` | `21474836480` | refuse work before the disk fills |
| `WORKER_MEMORY_LIMIT_BYTES` | `3221225472` | refuse work before the OOM killer fires |
| `STORAGE_MIN_FREE_BYTES` | `5368709120` | keep 5 GB free for the OS |

Never commit this file. It is not in git; the template contains no real secret.

## 10. systemd: supervision, shutdown, logs

Unit: `/etc/systemd/system/mediadock-api.service` (source:
`deploy/oracle/mediadock-api.service`).

```bash
sudo systemctl status mediadock-api          # state, RSS, recent lines
sudo systemctl restart mediadock-api
journalctl -u mediadock-api -f                # live structured JSON logs
journalctl -u mediadock-api --since '15 min ago' -o cat | jq -c 'select(.level!="info")'
```

Points that matter:

- `Restart=always`, `RestartSec=5`, `StartLimitIntervalSec=0`: a crash-loop stays visible instead of
  silently giving up.
- `KillSignal=SIGTERM` + `KillMode=mixed` + `TimeoutStopSec=45`: the app's own graceful shutdown runs
  — stop accepting work, drain the queue, **flush the job snapshot**, then exit. If it hangs, systemd
  escalates to SIGKILL after 45 s.
- `ProtectSystem=strict` + `ReadWritePaths=/var/lib/mediadock /var/log/mediadock`: the service cannot
  write anywhere else, so a path-traversal bug cannot rewrite the app or `/etc`.
- `PrivateTmp=yes`: yt-dlp/FFmpeg get their own `/tmp`, which also prevents cross-service temp snooping.
- Logs go to journald (stdout JSON) **and** optionally to `/var/log/mediadock/mediadock-api.log`
  (logrotate: daily, 14 rotations, compress). A log sink failure disables only the sink — it never
  takes the API down.

## 11. nginx: topology and the three locations that matter

Source: `deploy/oracle/nginx-mediadock.conf` + `deploy/oracle/proxy_params_mediadock`.

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo tail -f /var/log/nginx/mediadock.error.log
```

- `/` → static bundle, `try_files … /index.html` for client-side routes, `index.html` **never cached**
  (`no-store`/`no-cache`) so a deploy is picked up immediately; hashed assets cached 30 days.
- `/api/jobs/:id/events` → SSE: `proxy_buffering off`, `gzip off`, `proxy_read_timeout 1800s`.
  Buffering here would delay every progress event until the stream closed.
- `/api/jobs/:id/download` → `proxy_buffering off`, `gzip off`, 600 s read timeout: Range/206
  responses must reach the client byte-for-byte so resumable downloads keep working.
- Everything else under `/api/` uses the shared params file (`X-Forwarded-For`, `X-Forwarded-Proto`,
  `Host`), which is what `TRUST_PROXY=1` expects.
- `client_max_body_size 256k`: media never travels inbound; the API's JSON bodies are kilobytes.
- Security headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`) are set on every response. The CSP allows only `'self'` for scripts and
  connections — consistent with a same-origin deployment.

## 12. TLS with Let's Encrypt

```bash
# DNS first: an A record for mediadock.example.com → reserved public IP. Wait for propagation.
dig +short mediadock.example.com

sudo bash deploy/oracle/30-enable-https.sh mediadock.example.com you@example.com
```

The script rewrites `server_name`, refuses to continue if DNS does not resolve, warns when the DNS
answer differs from the host's public IP, runs `certbot --nginx --redirect --hsts --staple-ocsp`, then
verifies `https://<domain>/api/health`.

Renewal is automatic (`certbot.timer`, twice daily; nginx reload hook). Verify:

```bash
sudo systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

After TLS exists, set `FRONTEND_URL`/`CORS_ORIGINS` to the `https://` origin and restart the API.

## 13. Frontend deployment and the API URL

- Build: `npx ng build --configuration production` → `dist/mediadock/browser/` → `/var/www/mediadock`.
- Runtime config: `public/config.js` is copied into the bundle; `10-install-app.sh` overwrites it with
  `window.__MEDIADOCK_CONFIG__ = { apiBaseUrl: '/api' }`.
- Resolution order (`src/app/core/config/app-config.ts`): runtime config → `environment.apiBaseUrl`
  → `/api`. Nothing in the app hardcodes a host, so **no rebuild is needed to change the API origin**.
- Render rollback: the Render backend stays deployed. To send the Render-hosted frontend back to it,
  set `apiBaseUrl` to `https://media-downloader-backend-sq7i.onrender.com/api` in that deployment's
  `config.js` — no code change, no rebuild.

Hard-refresh once after cutover (old `index.html` may be cached in a tab), then confirm in DevTools
that API calls go to `https://<domain>/api/...`.

## 14. Durable jobs: what survives a restart

New in this migration (all server-side, no API change):

| Event | Behaviour |
| --- | --- |
| Job created, process killed (SIGKILL / power loss) | snapshot on disk (written on create and on every state change; terminal transitions flush immediately) |
| Process restarts, job was `queued` and never started | re-queued automatically (`JOB_RESUME_QUEUED=true`), with a history entry "Resumed after a server restart". `attempts` is unchanged — no work was done, so no retry was consumed. |
| Process restarts, job was `processing`/`retrying` | marked `failed` with `WORKER_LOST`, honestly: the child process and its partial media are gone |
| Graceful stop (systemd SIGTERM) | worker drains, in-flight job settles, snapshot flushed, files cleaned |
| Snapshot older than `JOB_TTL_MS` | dropped at load — no "download" links that cannot exist |
| Snapshot corrupt / unknown version | quarantined as `jobs.json.corrupt-<ts>`; the API boots empty instead of crashing |

Files:
- `/var/lib/mediadock/state/jobs.json` — mode `0600`, directory `0700`, written `tmp` + `fsync` +
  `rename` (atomic), so a crash mid-write leaves the previous good file.
- `JOB_PERSISTENCE=false` restores the old memory-only behaviour (useful for a stateless container).

What is **not** durable: the media files themselves are on `/var/lib/mediadock/temp` and are removed
by TTL/cleanup. A job that completed before the restart remains download-able only while its files
exist; jobs whose files are gone are dropped from the snapshot rather than advertised.

## 15. Media engine on ARM64

| Component | Source | Note |
| --- | --- | --- |
| FFmpeg / FFprobe | Ubuntu `ffmpeg` package | current release, `libmp3lame`/`aac` present; **do not** use the npm static binaries on arm64 — they are FFmpeg 4.1 (2018) |
| yt-dlp | `/opt/mediadock/venv/bin/yt-dlp` | Python package; the shipped `tools/yt-dlp.exe` is Windows x64 only and the standalone `yt-dlp_linux` binary is x86_64 — neither runs here |
| JS runtime | Node 22 (already installed) | YouTube player challenges; `YTDLP_JS_RUNTIMES=node` |
| Encoders | `FFMPEG_THREADS=2` | 2 OCPU: cap threads so one encode cannot starve the API |

Verify the engine is actually usable (not just installed):

```bash
sudo -u mediadock /opt/mediadock/venv/bin/yt-dlp --version
sudo -u mediadock /opt/mediadock/venv/bin/yt-dlp --js-runtimes node --version
curl -fsS http://127.0.0.1:8080/api/health/ready | jq '.checks | {ffmpeg: .ffmpeg.available, ffprobe: .ffprobe.available, engine: .mediaEngine}'
```

**Maintenance reality:** yt-dlp breaks when a platform changes; keep it current without redeploying
the app:

```bash
sudo -u mediadock /opt/mediadock/venv/bin/pip install -U yt-dlp
sudo systemctl restart mediadock-api     # the API probes the binary at boot
```

Consider a weekly timer for that once the deployment is trusted (it is *not* enabled by default,
because an unattended upgrade can also introduce a regression).

## 16. FFmpeg specifics on this hardware

- Container formats are remuxed with `-c copy` when the source codecs already fit (the common case),
  so CPU cost is I/O-bound, not encode-bound.
- Audio-only outputs use `aac` (m4a) and `libmp3lame` (mp3) — both present in Ubuntu's build.
- The pipeline is the same as before; nothing about ARM64 changes the arguments. Baseline verified in
  the sandbox: a fixture job produced a 45 514-byte MP4, `h264 640×360` + `aac`, 3.02 s.
- If you later see `Conversion failed!` only on the VPS, compare `ffmpeg -version` there: a distro
  build missing an encoder is the usual cause, and the API's capability check will already have
  dropped that format from the catalogue.

## 17. Filesystem layout and permissions

| Path | Owner / mode | Contents |
| --- | --- | --- |
| `/opt/mediadock/app` | `mediadock:mediadock` | git checkout (read-only at runtime) |
| `/opt/mediadock/venv` | `mediadock:mediadock` | Python venv with yt-dlp |
| `/var/lib/mediadock/temp` | `mediadock:mediadock 0750` | transient media, one subdir per job |
| `/var/lib/mediadock/state` | `mediadock:mediadock 0750` | `jobs.json` (0600) |
| `/var/log/mediadock` | `mediadock:mediadock 0750` | optional JSONL log |
| `/etc/mediadock/api.env` | `root:mediadock 0640` | configuration (may hold API keys) |
| `/var/www/mediadock` | `mediadock:mediadock` | static frontend bundle |
| `/var/backups/mediadock` | `root:root 0700` | backups (0600 archives) |

Disk layout: everything above lives on the boot volume except `/var/www` (also boot). If you later add
a block volume, mount it at `/var/lib/mediadock` — no configuration change is needed.

## 18. Disk lifecycle: TTLs, ceilings and cleanup

Three independent layers, so no single bug can fill the disk:

1. **Per-job TTL** — `JOB_TTL_MS` (30 min) after completion the job's directory is deleted by the
   in-process sweeper (`CLEANUP_INTERVAL_MS`), and the job disappears from the snapshot.
2. **Admission control** — `STORAGE_MIN_FREE_BYTES` (5 GB) and `MAX_TEMP_USAGE_BYTES` (20 GB): a new
   job is refused with `STORAGE_UNAVAILABLE` (+ `retryAfterSeconds`) instead of accepting work that
   cannot be stored. Cleanup runs on rejection, so the condition clears itself.
3. **Host hygiene** — `deploy/oracle/cleanup.sh` (dry-run first!) removes orphaned job dirs with no
   record, anything untouched for 2× TTL, old backups/logs, and vacuums the journal to 200 MB/14 days.

```bash
sudo bash deploy/oracle/cleanup.sh --dry-run      # always look first
sudo bash deploy/oracle/cleanup.sh
df -h /; du -sh /var/lib/mediadock/*
```

## 19. Backups and restore

```bash
sudo bash deploy/oracle/backup.sh                      # → /var/backups/mediadock/mediadock-<ts>.tar.gz
sudo bash deploy/oracle/restore.sh --list
sudo bash deploy/oracle/restore.sh /var/backups/mediadock/mediadock-<ts>.tar.gz
```

- Contents: `jobs.json`, `api.env`, and a `MANIFEST` (timestamp, host, git revision, node/ffmpeg
  versions). Daily at 03:30 via `mediadock-backup.timer`, 14 kept, each archive verified by listing it.
- **Not** backed up (by design): transient media (`/var/lib/mediadock/temp`) and the venv — both are
  reproducible. There is no database to dump (§ audit).
- Restore stops the service, copies the current state aside to `state/pre-restore-<ts>/`, restores,
  starts, and health-checks. A restore is itself reversible.
- **Offsite copy** is your job: `restic`/`rclone` to object storage, or `scp` to your machine. An
  OCI backup policy on the boot volume is the simplest safety net and is free within the tier.

Drill once (this is the step people skip):

```bash
sudo bash deploy/oracle/backup.sh
tar -tzf /var/backups/mediadock/mediadock-*.tar.gz | head
```

## 20. Monitoring and health

```bash
bash deploy/oracle/healthcheck.sh            # human readable, exit code 0/1/2/3
bash deploy/oracle/healthcheck.sh --quiet    # for cron / uptime monitors
```

Checks: `GET /api/health`, `GET /api/health/ready` (FFmpeg, FFprobe, engine availability), disk used %
and temp usage against the configured ceiling, service state, RSS, load.

Suggested cron (cheap, no external service):

```cron
*/10 * * * * /opt/mediadock/app/deploy/oracle/healthcheck.sh --quiet || logger -t mediadock "healthcheck failed"
```

External uptime monitors should hit `https://<domain>/api/health` and treat non-200 as down. The
public payload is intentional and contains no internals.

## 21. Updating and rolling back

```bash
# Normal update (git ref = main by default)
sudo bash deploy/oracle/update.sh

# Roll back to the revision that was deployed before the last update
sudo bash deploy/oracle/update.sh --rollback
```

`update.sh` records the current commit, runs the installer, and **automatically rolls back** if
`/api/health` or `/api/health/ready` does not come back green. Rollback re-checks out the previous
commit and reinstalls (the job snapshot is untouched by both directions; jobs that cannot survive a
restart are marked failed honestly, §14).

Maintenance window behaviour: a deploy drops the container's in-flight job (marked `WORKER_LOST`) but
keeps queued jobs and completed-job metadata. There is no zero-downtime hand-over on a single VPS —
with `JOB_CONCURRENCY=1` and personal-scale traffic, a 5–10 s restart is the honest trade-off.

## 22. Security checklist

| Area | Control in this deployment |
| --- | --- |
| SSH | key-only, `PermitRootLogin prohibit-password`, UFW allow from your IP; optional fail2ban |
| Network exposure | API on `127.0.0.1:8080`; UFW denies 8080; Security List never opens it |
| Secrets | none in git; `api.env` is `0640 root:mediadock`; logs redact tokens (`[redacted]`) |
| CORS | explicit `CORS_ORIGINS` + `FRONTEND_URL`; no `*` in production |
| Rate limits | per-IP, per-route (general/inspect/jobs/download); `TRUST_PROXY=1` matches nginx exactly |
| Process spawning | `spawn` with argument arrays, never a shell; no user input reaches a command string |
| Path handling | job ids validated; downloads resolved under `TEMP_DIR` and rejected if they escape it |
| Transport | TLS 1.2+, HSTS, OCSP stapling; HTTP 301 → HTTPS |
| Headers | CSP (self-only), `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy` |
| Filesystem | systemd `ProtectSystem=strict` + explicit `ReadWritePaths`; state `0600`; no world-writable dirs |
| Errors | API responses carry a code + `requestId`; raw stderr stays in logs, never in the response |
| Updates | Ubuntu unattended-upgrades for security patches; yt-dlp updates are deliberate (§15) |

```bash
sudo apt-get install -y unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades
sudo ufw status verbose
sudo ss -tlnp | grep -E ':(22|80|443|8080)'    # 8080 must show 127.0.0.1 only
```

## 23. Cost control: staying at ₹0

- **Shapes:** only `VM.Standard.A1.Flex` (Always Free: 4 OCPU / 24 GB total per tenancy) and
  `VM.Standard.E2.1.Micro` if you ever need a second tiny box. Never pick a paid shape "temporarily".
- **Storage:** 200 GB total Always Free across boot + block volumes. 100 GB boot leaves 100 GB.
- **Egress:** 10 TB/month; a 50 MB download is 0.0005 % of it.
- **Never enable:** OCI Autonomous Database, Load Balancer, NAT Gateway, Object Storage beyond the free
  20 GB, FastConnect, or "upgrade to pay as you go" features that abandon the free tier.
- **Watch for:** idle reclamation (Oracle may reclaim idle Always Free compute — keep the instance in
  use, and keep backups offsite), and the "Always Free" flag disappearing from a resource after an
  account change.
- **Budgets:** Billing → Budgets → create a ₹0/₹1 budget with an alert, so a stray paid resource
  emails you before the month ends.
- Nothing in `deploy/oracle/` provisions or calls a paid service.

## 24. Cutover runbook, verification, and known limitations

### 24.1 Pre-cutover (Render keeps serving)

1. Complete §4–§8. Confirm `curl http://127.0.0.1:8080/api/health` on the box returns `ok`.
2. From your **laptop**, before DNS changes:
   `curl -H 'Host: mediadock.example.com' http://<PUBLIC_IP>/api/health`
3. Run the smoke tests in §24.4 against `http://<PUBLIC_IP>` (Host header trick) or a temporary
   `sslip.io` hostname.
4. Take a Render-side note of the current deployment id (rollback reference).

### 24.2 DNS cutover (`[CONSOLE]`, ⚠ not executed here)

1. Lower the TTL on the A record to 60 s (an hour before).
2. Point the A record at the reserved public IP. Keep the **API** hostname record untouched until the
   frontend has been verified, if you run them on separate names.
3. Wait for propagation: `dig +short mediadock.example.com` from two networks.
4. `sudo bash deploy/oracle/30-enable-https.sh <domain> <email>`.
5. Reload in a private window, hard-refresh, run §24.4 end to end.

### 24.3 Rollback (zero data loss)

- **Frontend:** set `config.js` `apiBaseUrl` back to the Render API URL (§13) — instant, no rebuild.
- **DNS:** repoint the A record to the previous target (Render) and restore the old TTL.
- **App on the VPS:** `sudo bash deploy/oracle/update.sh --rollback`.
- **State:** `sudo bash deploy/oracle/restore.sh <archive>` if a bad deploy corrupted `jobs.json`.
- Render's configuration (`render.yaml`) is untouched by this migration, which is what makes the
  frontend rollback a config edit rather than a redeploy.

### 24.4 Verification the operator should run on the live box

```bash
BASE=https://mediadock.example.com
curl -fsS $BASE/api | jq '.data.service'            # service banner
curl -fsS $BASE/api/health | jq '.status'           # "ok"
curl -fsS $BASE/api/health/ready | jq '.checks.ffmpeg.available'   # true
# inspect → create job → poll → download (replace the URL with a public post you have the right to save)
curl -fsS -X POST $BASE/api/media/inspect -H 'content-type: application/json' \
  -d '{"url":"https://www.youtube.com/watch?v=aqz-KE-bpKQ"}' | jq '.data.title'
```

Then in the browser: paste the same URL, watch progress (SSE), download the file, delete the job, and
repeat once while running `sudo systemctl restart mediadock-api` mid-queue to confirm the restart
behaviour in §14.

### 24.5 Known limitations (state them, do not hide them)

1. **A platform block on the VPS's egress IP cannot be fixed in code.** If YouTube/Instagram refuses
   requests from that IP (429/403/"confirm you're not a robot"), no configuration here changes it.
   The API reports the honest error (`PROVIDER_UNAVAILABLE` / `RATE_LIMITED`) and does not fake a
   result. Options are: different egress, a provider API key, or accepting the limitation.
2. **No proxy rotation, no cookie extraction, no bypassing bot checks** — out of scope by design.
3. **Single instance, no HA.** A reboot drops in-flight jobs (marked failed honestly). Queued jobs and
   job metadata survive.
4. **Local Windows development is unchanged**: `npm start` + `npm test` in `backend/` still work with
   the default in-repo `STATE_DIR`/`TEMP_DIR`; nothing in this migration requires Linux to develop.
5. **Cloud steps are unverified.** Instance creation, Security List, DNS and Let's Encrypt are marked
   ⚠ above. The application-level behaviour (state durability, resume, ceilings, FFmpeg pipeline) was
   verified in the sandbox; see `docs/ORACLE-MIGRATION-REPORT.md` for the exact PASS/FAIL table.
