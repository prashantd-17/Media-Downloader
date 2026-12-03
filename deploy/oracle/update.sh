#!/usr/bin/env bash
#
# MediaDock — deploy a new revision (or roll back to a previous one).
#
#   sudo bash update.sh                 # pull the tracked ref, rebuild, restart, health-check
#   sudo bash update.sh --rollback      # return to the revision recorded before the last update
#
# This is a thin, honest wrapper: it records the current commit, runs 10-install-app.sh, and rolls
# back automatically if the new revision does not become healthy. Nothing here touches Render — the
# Render deployment keeps running untouched until DNS is cut over.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/mediadock/app}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${APP_DIR}/.deployed-revision"
PREVIOUS_FILE="${APP_DIR}/.previous-revision"
GIT_REF="${GIT_REF:-main}"
SERVICE="mediadock-api.service"

log() { printf '[update] %s\n' "$*"; }
die() { printf '[update] ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || die "run as root"
[[ -d "${APP_DIR}/.git" ]] || die "no checkout at ${APP_DIR} — run 10-install-app.sh first"

healthy() {
  systemctl is-active --quiet "$SERVICE" || return 1
  curl -fsS --max-time 10 http://127.0.0.1:8080/api/health >/dev/null || return 1
  curl -fsS --max-time 10 http://127.0.0.1:8080/api/health/ready >/dev/null || return 1
}

if [[ "${1:-}" == "--rollback" ]]; then
  [[ -f "$PREVIOUS_FILE" ]] || die "no previous revision recorded"
  TARGET="$(cat "$PREVIOUS_FILE")"
  log "rolling back to ${TARGET}"
  git -C "$APP_DIR" fetch --depth 1 origin "$TARGET" || true
  git -C "$APP_DIR" checkout --force "$TARGET"
  bash "$HERE/10-install-app.sh"
  healthy || die "rollback target is unhealthy too — investigate before touching DNS"
  log "rollback healthy at ${TARGET}"
  exit 0
fi

CURRENT="$(git -C "$APP_DIR" rev-parse HEAD)"
echo "$CURRENT" > "$PREVIOUS_FILE"
log "current revision ${CURRENT:0:8} recorded as rollback target"

log "deploying latest ${GIT_REF}…"
bash "$HERE/10-install-app.sh" "" "$GIT_REF"

if ! healthy; then
  log "new revision is NOT healthy — rolling back automatically"
  bash "$0" --rollback
  die "update failed and was rolled back; see: journalctl -u ${SERVICE} -n 100"
fi

NEW="$(git -C "$APP_DIR" rev-parse HEAD)"
echo "$NEW" > "$STATE_FILE"
log "healthy at ${NEW:0:8}"
log "rollback if needed: sudo bash $HERE/update.sh --rollback"
