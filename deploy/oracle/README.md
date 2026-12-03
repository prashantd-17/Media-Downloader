# `deploy/oracle/` — Oracle Cloud (Always Free, ARM64) deployment assets

Everything here targets a single Ubuntu ARM64 instance (`VM.Standard.A1.Flex`, 2 OCPU / 12 GB) with
systemd + nginx. The full runbook, including the `[CONSOLE]` steps this directory cannot automate, is
[`docs/ORACLE-DEPLOYMENT.md`](../../docs/ORACLE-DEPLOYMENT.md). Verified/not-verified status:
[`docs/ORACLE-MIGRATION-REPORT.md`](../../docs/ORACLE-MIGRATION-REPORT.md).

| File | Run as | Purpose | Guide |
| --- | --- | --- | --- |
| `00-bootstrap.sh` | root, once | arch check, apt packages (FFmpeg, nginx, certbot…), Node 22 LTS, service user + directories, UFW | §7 |
| `10-install-app.sh` | root, repeatable | clone/update the repo, yt-dlp venv, `npm ci`, Angular build, systemd units, nginx site, first health check | §8 |
| `30-enable-https.sh` | root, once | DNS check + `certbot --nginx` (TLS, HSTS, redirect) and HTTPS health check | §12 |
| `update.sh` | root | deploy the tracked ref, health-gate it, auto-rollback on failure (`--rollback` to go back manually) | §21 |
| `backup.sh` | root or timer | job snapshot + `api.env` + manifest → `/var/backups/mediadock`, 14 kept, verified | §19 |
| `restore.sh` | root | stop → keep current state aside → restore → start → health check (`--list` to browse) | §19 |
| `healthcheck.sh` | any | `/api/health`, `/api/health/ready`, disk, temp ceiling, service state; `--quiet` for cron | §20 |
| `cleanup.sh` | root | orphaned job dirs, stale media, old backups/logs, journal vacuum; `--dry-run` first | §18 |
| `mediadock-api.service` | — | systemd unit: `Restart=always`, SIGTERM drain, hardening | §10 |
| `mediadock-backup.service` / `.timer` | — | daily 03:30 backup | §19 |
| `mediadock.env.example` | — | `/etc/mediadock/api.env` template; every key is validated at boot by `backend/src/config/env.js` | §9 |
| `nginx-mediadock.conf` | — | SPA + `/api` proxy, SSE and Range locations, security headers | §11 |
| `proxy_params_mediadock` | — | shared `X-Forwarded-*` headers (matches `TRUST_PROXY=1`) | §11 |
| `logrotate-mediadock` | — | rotates `/var/log/mediadock/*.log` (journald needs nothing) | §10 |

Order of operations: `00-bootstrap.sh` → `10-install-app.sh` → edit `/etc/mediadock/api.env` →
DNS → `30-enable-https.sh` → verify (§24.4 of the guide).

Nothing here provisions a paid resource, and nothing here modifies the Render blueprint — Render stays
deployed as the rollback target.
