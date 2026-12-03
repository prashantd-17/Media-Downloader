#!/usr/bin/env bash
#
# MediaDock — health / capacity check for a VPS deployment.
#
#   bash healthcheck.sh            # human readable
#   bash healthcheck.sh --quiet    # exit code only (for cron/UptimeRobot-style monitors)
#
# Exit codes: 0 healthy · 1 API unhealthy · 2 disk/temp pressure · 3 media tooling missing.
# Never prints secrets: only booleans, sizes and the public health payload's status fields.

set -uo pipefail

API_BASE="${API_BASE:-http://127.0.0.1:8080/api}"
TEMP_DIR="${TEMP_DIR:-/var/lib/mediadock/temp}"
WARN_DISK_PCT="${WARN_DISK_PCT:-85}"
MAX_TEMP_BYTES="${MAX_TEMP_USAGE_BYTES:-21474836480}"
QUIET=0
[[ "${1:-}" == "--quiet" ]] && QUIET=1

say() { ((QUIET)) || printf '%s\n' "$*"; }
fail() { printf '[health] FAIL: %s\n' "$*" >&2; }

STATUS=0

# ---- 1. liveness -----------------------------------------------------------
HEALTH="$(curl -fsS --max-time 10 "${API_BASE}/health" 2>/dev/null)" || {
  fail "GET ${API_BASE}/health did not answer"
  exit 1
}
# The API always answers inside the {success,data} envelope; accept a bare payload too so the check
# keeps working if it is pointed at a proxy that unwraps it.
HEALTH_DATA="$(printf '%s' "$HEALTH" | jq -c '.data // .' 2>/dev/null)"
say "health: $(printf '%s' "$HEALTH_DATA" | jq -r '"\(.status) v\(.version)"' 2>/dev/null || echo ok)"

# ---- 2. readiness ---------------------------------------------------------
READY="$(curl -fsS --max-time 10 "${API_BASE}/health/ready" 2>/dev/null)" || {
  fail "GET ${API_BASE}/health/ready not ready"
  STATUS=1
}
if [[ -n "${READY:-}" ]]; then
  READY_DATA="$(printf '%s' "$READY" | jq -c '.data // .' 2>/dev/null)"
  say "ready: $(printf '%s' "$READY_DATA" | jq -r '.status' 2>/dev/null || echo unknown)"
  FFMPEG_OK="$(printf '%s' "$READY_DATA" | jq -r '.checks.ffmpeg.available // false' 2>/dev/null || echo false)"
  FFPROBE_OK="$(printf '%s' "$READY_DATA" | jq -r '.checks.ffprobe.available // false' 2>/dev/null || echo false)"
  if [[ "$FFMPEG_OK" != "true" || "$FFPROBE_OK" != "true" ]]; then
    fail "media tooling unavailable (ffmpeg=${FFMPEG_OK} ffprobe=${FFPROBE_OK})"
    STATUS=3
  else
    say "media tooling: ffmpeg + ffprobe available"
  fi
fi

# ---- 3. disk capacity -----------------------------------------------------
if [[ -d "$TEMP_DIR" ]]; then
  USED_PCT="$(df --output=pcent "$TEMP_DIR" | tail -n1 | tr -dc '0-9')"
  say "disk used: ${USED_PCT}% (warn at ${WARN_DISK_PCT}%)"
  if ((USED_PCT >= WARN_DISK_PCT)); then
    fail "disk usage ${USED_PCT}% ≥ ${WARN_DISK_PCT}% — the API will start refusing new jobs"
    STATUS=2
  fi
  TEMP_BYTES="$(du -sb "$TEMP_DIR" 2>/dev/null | cut -f1)"
  say "temp media: $(numfmt --to=iec --suffix=B "${TEMP_BYTES:-0}") (ceiling $(numfmt --to=iec --suffix=B "$MAX_TEMP_BYTES"))"
  if ((${TEMP_BYTES:-0} >= MAX_TEMP_BYTES)); then
    fail "temp media at/over the configured ceiling — job creation will report STORAGE_UNAVAILABLE"
    STATUS=2
  fi
else
  fail "TEMP_DIR ${TEMP_DIR} is missing"
  STATUS=2
fi

# ---- 4. process + memory --------------------------------------------------
if systemctl is-active --quiet mediadock-api.service 2>/dev/null; then
  RSS_KB="$(systemctl show -p MemoryCurrent --value mediadock-api.service 2>/dev/null)"
  if [[ "$RSS_KB" =~ ^[0-9]+$ ]]; then
    say "api RSS: $(numfmt --to=iec --suffix=B $((RSS_KB / 1024)))"
  fi
  say "service: active"
else
  fail "mediadock-api.service is not active"
  STATUS=1
fi
say "uptime/load: $(uptime | sed 's/.*load average/load average/')"

((QUIET)) && exit "$STATUS"
case "$STATUS" in
  0) say "RESULT: healthy" ;;
  1) say "RESULT: API unhealthy" ;;
  2) say "RESULT: capacity pressure" ;;
  3) say "RESULT: media tooling missing" ;;
esac
exit "$STATUS"
