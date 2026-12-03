#!/usr/bin/env bash
#
# MediaDock — restore job state + configuration from a backup archive.
#
#   sudo bash restore.sh --list
#   sudo bash restore.sh /var/backups/mediadock/mediadock-20260101T033000Z.tar.gz [--yes]
#
# Safety model:
#   * the service is stopped first (no writer can race the restore);
#   * the current state/config are copied aside to /var/lib/mediadock/state/pre-restore-<stamp>/ so a
#     restore can itself be undone without a backup;
#   * the archive's manifest is printed so you can confirm the revision you are going back to;
#   * only jobs.json and api.env are restored — nothing else, and no media (there is none in state).

set -euo pipefail

STATE_DIR="${STATE_DIR:-/var/lib/mediadock/state}"
ETC_FILE="${ETC_FILE:-/etc/mediadock/api.env}"
OUT_DIR="${OUT_DIR:-/var/backups/mediadock}"
SERVICE="mediadock-api.service"
ASSUME_YES=0
ARCHIVE=""

log() { printf '[restore] %s\n' "$*"; }
die() { printf '[restore] ERROR: %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --list) ls -lh "${OUT_DIR}"/mediadock-*.tar.gz 2>/dev/null || die "no archives in ${OUT_DIR}"; exit 0 ;;
    --yes|-y) ASSUME_YES=1 ;;
    -*) die "unknown option: $arg" ;;
    *) ARCHIVE="$arg" ;;
  esac
done

[[ "$(id -u)" -eq 0 ]] || die "run as root"
[[ -n "$ARCHIVE" && -f "$ARCHIVE" ]] || die "usage: restore.sh <archive> [--yes]   (see --list)"
tar -tzf "$ARCHIVE" >/dev/null || die "archive is unreadable: $ARCHIVE"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$ARCHIVE" -C "$WORK"

echo "--- archive manifest ------------------------------------------------"
cat "$WORK/MANIFEST" 2>/dev/null || log "no manifest in archive"
echo "---------------------------------------------------------------------"
log "state records: $(jq '.jobs | length' "$WORK/state/jobs.json" 2>/dev/null || echo 'absent')"

if ((!ASSUME_YES)); then
  read -r -p "[restore] Proceed? The API will be stopped. [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]] || die "aborted by user"
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
log "stopping ${SERVICE}…"
systemctl stop "$SERVICE" || true

install -d -m 0750 "$STATE_DIR/pre-restore-${STAMP}"
[[ -f "${STATE_DIR}/jobs.json" ]] && cp -p "${STATE_DIR}/jobs.json" "$STATE_DIR/pre-restore-${STAMP}/" || true
[[ -f "$ETC_FILE" ]] && cp -p "$ETC_FILE" "${STATE_DIR}/pre-restore-${STAMP}/api.env" || true

if [[ -f "$WORK/state/jobs.json" ]]; then
  install -m 0600 -o mediadock -g mediadock "$WORK/state/jobs.json" "${STATE_DIR}/jobs.json"
  log "restored job state"
else
  log "archive has no job state — leaving the current file untouched"
fi

if [[ -f "$WORK/etc/api.env" ]]; then
  install -m 0640 -o root -g mediadock "$WORK/etc/api.env" "$ETC_FILE"
  log "restored configuration"
fi

log "starting ${SERVICE}…"
systemctl start "$SERVICE"
sleep 2
systemctl is-active --quiet "$SERVICE" || die "service did not come back — check: journalctl -u ${SERVICE} -n 50"
curl -fsS http://127.0.0.1:8080/api/health >/dev/null && log "health check OK"
log "done. Previous state kept in ${STATE_DIR}/pre-restore-${STAMP}"
