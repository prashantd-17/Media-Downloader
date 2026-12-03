#!/usr/bin/env bash
#
# MediaDock — backup job state + configuration.
#
#   sudo bash backup.sh [output-dir]        # default: /var/backups/mediadock
#
# What is worth backing up on this deployment:
#   * /var/lib/mediadock/state/jobs.json  — the durable job snapshot (metadata only, no media);
#   * /etc/mediadock/api.env              — the configuration (contains no secret by default, but
#                                           treat it as sensitive anyway: it may hold API keys);
#   * the deployed revision, so a restore can name the exact commit.
#
# Deliberately NOT backed up: /var/lib/mediadock/temp (ephemeral media, rebuilt on demand) and the
# yt-dlp venv (recreated by 10-install-app.sh). There is no database in this project.
#
# Retention: the 14 most recent archives are kept. Runs daily via mediadock-backup.timer.

set -euo pipefail

STATE_DIR="${STATE_DIR:-/var/lib/mediadock/state}"
ETC_FILE="${ETC_FILE:-/etc/mediadock/api.env}"
APP_DIR="${APP_DIR:-/opt/mediadock/app}"
OUT_DIR="${1:-${OUT_DIR:-/var/backups/mediadock}}"
KEEP=14
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="${OUT_DIR}/mediadock-${STAMP}.tar.gz"

log() { printf '[backup] %s\n' "$*"; }
die() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

mkdir -p "$OUT_DIR"
chmod 0700 "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/state" "$WORK/etc"

if [[ -f "${STATE_DIR}/jobs.json" ]]; then
  # cp is not atomic w.r.t. a running writer, but the snapshot itself is written via
  # tmp+rename, so any file we see is a complete, self-consistent document.
  cp -p "${STATE_DIR}/jobs.json" "$WORK/state/jobs.json"
  log "captured job state ($(jq '.jobs | length' "$WORK/state/jobs.json" 2>/dev/null || echo '?') records)"
else
  log "no job state file yet — nothing to capture there"
fi
[[ -f "$ETC_FILE" ]] && cp -p "$ETC_FILE" "$WORK/etc/api.env" || log "no api.env found"

{
  echo "created_at=${STAMP}"
  echo "host=$(hostname)"
  if [[ -d "$APP_DIR/.git" ]]; then
    echo "revision=$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || echo unknown)"
    echo "branch=$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
  else
    echo "revision=unknown"
  fi
  echo "node=$(node -v 2>/dev/null || echo unknown)"
  echo "ffmpeg=$(ffmpeg -hide_banner -version 2>/dev/null | head -n1 || echo unknown)"
} > "$WORK/MANIFEST"

tar -czf "$ARCHIVE" -C "$WORK" .
chmod 0600 "$ARCHIVE"
log "wrote ${ARCHIVE} ($(du -h "$ARCHIVE" | cut -f1))"

# Retention.
mapfile -t OLD < <(ls -1t "${OUT_DIR}"/mediadock-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)))
if ((${#OLD[@]})); then
  printf '%s\n' "${OLD[@]}" | xargs -r rm -f
  log "pruned ${#OLD[@]} old archive(s), keeping ${KEEP}"
fi

# A backup nobody verified is a hope, not a backup.
tar -tzf "$ARCHIVE" >/dev/null || die "the archive just written is unreadable"
log "archive verified"
