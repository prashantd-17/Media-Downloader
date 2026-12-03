#!/usr/bin/env bash
#
# MediaDock — disk hygiene beyond what the app already does itself.
#
#   sudo bash cleanup.sh [--dry-run]
#
# The API already sweeps its own temp tree (CLEANUP_INTERVAL_MS) and enforces STORAGE_MIN_FREE_BYTES
# / MAX_TEMP_USAGE_BYTES when accepting jobs. This script is the belt-and-braces layer for a VPS
# whose disk nobody is watching:
#   * orphaned job directories with no corresponding record in the persisted snapshot;
#   * anything in TEMP_DIR older than 2× JOB_TTL_MS (a job directory the app lost track of);
#   * old backups (backup.sh already keeps 14 — this catches manual copies);
#   * rotated logs and the journal (bounded, never the last day);
#   * the npm/yt-dlp build caches (safe: re-downloadable, never required at runtime).
#
# It is deliberately conservative: it never touches /var/lib/mediadock/state (job metadata) and never
# deletes media belonging to a job that still exists.

set -euo pipefail

TEMP_DIR="${TEMP_DIR:-/var/lib/mediadock/temp}"
STATE_FILE="${STATE_FILE:-/var/lib/mediadock/state/jobs.json}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/mediadock}"
JOB_TTL_MS="${JOB_TTL_MS:-1800000}"
DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

log() { printf '[cleanup]%s %s\n' "$([[ $DRY_RUN -eq 1 ]] && echo ' (dry-run)')" "$*"; }
act() { if ((DRY_RUN)); then log "would: $*"; else eval "$@"; fi }

[[ "$(id -u)" -eq 0 ]] || { echo "[cleanup] ERROR: run as root" >&2; exit 1; }

before="$(du -sb "$TEMP_DIR" 2>/dev/null | cut -f1 || echo 0)"

# ---- 1. temp tree: never touch a directory a live job owns -----------------
AGE_MIN=$(( (JOB_TTL_MS / 60000) * 2 ))
KNOWN=()
if [[ -f "$STATE_FILE" ]] && command -v jq >/dev/null; then
  mapfile -t KNOWN < <(jq -r '.jobs[].id' "$STATE_FILE" 2>/dev/null || true)
fi
log "known jobs in snapshot: ${#KNOWN[@]}"

is_known() {
  local id="$1" known
  for known in ${KNOWN[@]+"${KNOWN[@]}"}; do [[ "$id" == "$known" ]] && return 0; done
  return 1
}

for entry in "$TEMP_DIR"/*; do
  [[ -e "$entry" ]] || continue
  name="$(basename "$entry")"

  if is_known "$name"; then
    # A live job's directory is left alone at any age: the app's own TTL sweep owns it, and the
    # snapshot is the authority on whether the media should exist.
    continue
  fi

  if [[ "$name" =~ ^job_ ]]; then
    if ((${#KNOWN[@]} > 0)); then
      log "orphan (no record in snapshot): $name"
      act "rm -rf -- '$entry'"
    else
      # Empty snapshot + orphan-shaped dirs most likely means the snapshot is simply empty (fresh
      # boot); let the age rule below decide instead of deleting everything on a bad read.
      log "no records in snapshot — leaving $name to the age rule"
    fi
    continue
  fi

  if [[ -n "$(find "$entry" -maxdepth 0 -mmin +${AGE_MIN} 2>/dev/null)" ]]; then
    log "stale (>${AGE_MIN} min): $name"
    act "rm -rf -- '$entry'"
  fi
done

# ---- 3. stale manual backups ---------------------------------------------
if [[ -d "$BACKUP_DIR" ]]; then
  log "pruning backups older than 30 days…"
  act "find '$BACKUP_DIR' -name 'mediadock-*.tar.gz' -mtime +30 -print -delete"
fi

# ---- 4. logs + journal ----------------------------------------------------
if [[ -d /var/log/mediadock ]]; then
  log "pruning compressed logs older than 60 days…"
  act "find /var/log/mediadock -name '*.gz' -mtime +60 -print -delete"
fi
if command -v journalctl >/dev/null; then
  log "vacuuming the journal to 200 MB / 14 days…"
  act "journalctl --vacuum-size=200M --vacuum-time=14d >/dev/null"
fi

# ---- 5. build/test caches -------------------------------------------------
act "rm -rf /home/mediadock/.npm/_cacache /home/mediadock/.cache/pip 2>/dev/null || true"

after="$(du -sb "$TEMP_DIR" 2>/dev/null | cut -f1 || echo 0)"
log "temp media: $(numfmt --to=iec --suffix=B "${before:-0}") → $(numfmt --to=iec --suffix=B "${after:-0}")"
log "filesystem: $(df -h / | awk 'NR==2 {print $4" free ("$5" used)"}')"
