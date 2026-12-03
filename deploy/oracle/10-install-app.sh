#!/usr/bin/env bash
#
# MediaDock — install / update the application on an Ubuntu ARM64 host.
#
#   sudo bash 10-install-app.sh <git-repo-url> [git-ref]
#
# Examples:
#   sudo bash 10-install-app.sh https://github.com/prashantd-17/Media-Downloader.git main
#   sudo bash 10-install-app.sh            # re-deploy the already-cloned checkout (update path)
#
# What it does:
#   1. clones or fast-forwards the repository into /opt/mediadock/app;
#   2. creates a Python venv with yt-dlp (ARM64-safe; no pip --break-system-packages);
#   3. installs backend production dependencies and builds the Angular frontend;
#   4. writes the systemd unit + nginx site (templates live next to this script);
#   5. starts the API and prints the health result.
#
# It never edits /etc/mediadock/api.env: that file holds the deployment's configuration and is only
# created from the template the first time. Re-running this script is the supported update path.

set -euo pipefail

APP_USER="mediadock"
APP_ROOT="/opt/mediadock"
APP_DIR="${APP_ROOT}/app"
VENV="${APP_ROOT}/venv"
DATA_ROOT="/var/lib/mediadock"
LOG_ROOT="/var/log/mediadock"
ETC_ROOT="/etc/mediadock"
WEB_ROOT="/var/www/mediadock"
REPO_URL="${1:-}"
GIT_REF="${2:-main}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log()  { printf '\033[1;36m[install]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[install] WARN:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[install] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || die "run as root: sudo bash $0"
id -u "$APP_USER" >/dev/null 2>&1 || die "user ${APP_USER} is missing — run 00-bootstrap.sh first"
command -v node >/dev/null || die "node is missing — run 00-bootstrap.sh first"
command -v ffmpeg >/dev/null || die "ffmpeg is missing — run 00-bootstrap.sh first"

# --------------------------------------------------------------------------- code
if [[ ! -d "$APP_DIR/.git" ]]; then
  [[ -n "$REPO_URL" ]] || die "no checkout at ${APP_DIR} and no repository URL given"
  log "cloning ${REPO_URL} (${GIT_REF}) → ${APP_DIR}"
  install -d -m 0755 -o "$APP_USER" -g "$APP_USER" "$APP_ROOT"
  sudo -u "$APP_USER" git clone --depth 1 --branch "$GIT_REF" "$REPO_URL" "$APP_DIR"
else
  log "updating existing checkout in ${APP_DIR}…"
  sudo -u "$APP_USER" git -C "$APP_DIR" fetch --depth 1 origin "$GIT_REF"
  # Hard reset keeps the working tree exactly equal to the ref; the app has no local edits by design.
  sudo -u "$APP_USER" git -C "$APP_DIR" checkout --force FETCH_HEAD
fi
REV="$(sudo -u "$APP_USER" git -C "$APP_DIR" rev-parse --short HEAD)"
log "deployed revision: ${REV}"

# --------------------------------------------------------------------------- yt-dlp (ARM64-safe)
if [[ ! -x "${VENV}/bin/yt-dlp" ]]; then
  log "creating venv and installing yt-dlp…"
  install -d -m 0755 -o "$APP_USER" -g "$APP_USER" "$VENV"
  sudo -u "$APP_USER" python3 -m venv "$VENV"
  sudo -u "$APP_USER" "${VENV}/bin/pip" install --quiet --upgrade pip
  sudo -u "$APP_USER" "${VENV}/bin/pip" install --quiet --upgrade yt-dlp
else
  log "upgrading yt-dlp in place (yt-dlp releases tracker changes constantly)…"
  sudo -u "$APP_USER" "${VENV}/bin/pip" install --quiet --upgrade yt-dlp
fi
"${VENV}/bin/yt-dlp" --version
# The engine needs a JS runtime for YouTube's player challenges; Node is already on the box.
"${VENV}/bin/yt-dlp" --js-runtimes node --version >/dev/null \
  || warn "yt-dlp cannot see the node runtime — set YTDLP_JS_RUNTIMES accordingly"

# --------------------------------------------------------------------------- backend dependencies
log "installing backend dependencies (npm ci --omit=dev)…"
cd "$APP_DIR/backend"
sudo -u "$APP_USER" npm ci --omit=dev --no-audit --no-fund

# --------------------------------------------------------------------------- frontend build
log "building the Angular frontend…"
cd "$APP_DIR"
# --legacy-peer-deps mirrors the repository's documented install (Angular 21 + vitest toolchain).
sudo -u "$APP_USER" npm ci --legacy-peer-deps --no-audit --no-fund
sudo -u "$APP_USER" npx ng build --configuration production
rsync -a --delete "$APP_DIR/dist/mediadock/browser/" "$WEB_ROOT/"
# Runtime API configuration: same-origin /api through nginx (no hardcoded host).
cat > "$WEB_ROOT/config.js" <<'CONFIG'
window.__MEDIADOCK_CONFIG__ = { apiBaseUrl: '/api' };
CONFIG
chown -R "$APP_USER:$APP_USER" "$WEB_ROOT"

# --------------------------------------------------------------------------- configuration
if [[ ! -f "$ETC_ROOT/api.env" ]]; then
  log "creating ${ETC_ROOT}/api.env from the template (edit it: domains, secrets)…"
  install -m 0640 -o root -g "$APP_USER" "$HERE/mediadock.env.example" "$ETC_ROOT/api.env"
  warn "the API will start with the template values; CORS_ORIGINS must match your frontend origin."
else
  log "keeping existing ${ETC_ROOT}/api.env"
fi

# --------------------------------------------------------------------------- systemd
log "installing systemd unit…"
install -m 0644 "$HERE/mediadock-api.service" /etc/systemd/system/mediadock-api.service
install -m 0644 "$HERE/mediadock-backup.service" /etc/systemd/system/mediadock-backup.service
install -m 0644 "$HERE/mediadock-backup.timer" /etc/systemd/system/mediadock-backup.timer
install -m 0644 "$HERE/logrotate-mediadock" /etc/logrotate.d/mediadock
systemctl daemon-reload
systemctl enable mediadock-api.service >/dev/null
systemctl enable --now mediadock-backup.timer >/dev/null

# --------------------------------------------------------------------------- nginx
log "installing nginx site…"
install -m 0644 "$HERE/proxy_params_mediadock" /etc/nginx/proxy_params_mediadock
install -m 0644 "$HERE/nginx-mediadock.conf" /etc/nginx/sites-available/mediadock
ln -sfn /etc/nginx/sites-available/mediadock /etc/nginx/sites-enabled/mediadock
rm -f /etc/nginx/sites-enabled/default
nginx -t

# --------------------------------------------------------------------------- start
log "starting services…"
systemctl restart mediadock-api.service
systemctl reload nginx
sleep 2
systemctl is-active --quiet mediadock-api.service || {
  journalctl -u mediadock-api.service -n 40 --no-pager
  die "the API failed to start (see the journal above)"
}
curl -fsS http://127.0.0.1:8080/api/health | jq '{status, version, checks: {ffmpeg: .checks.ffmpeg.available, ffprobe: .checks.ffprobe.available, engine: .checks.mediaEngine}}' \
  || warn "health endpoint did not answer with JSON"

log "installed revision ${REV}."
log "next: edit ${ETC_ROOT}/api.env (CORS_ORIGINS/FRONTEND_URL), then 'sudo bash ${HERE}/30-enable-https.sh <domain> <email>'"
