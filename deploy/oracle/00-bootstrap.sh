#!/usr/bin/env bash
#
# MediaDock — Oracle Cloud (Ubuntu ARM64) bootstrap.
#
# Run ONCE on a fresh Ampere A1 instance, as root (or with sudo):
#
#   sudo bash 00-bootstrap.sh
#
# What it does — and nothing else:
#   1. verifies the host really is ARM64/aarch64 Ubuntu and warns (does not fail) otherwise;
#   2. installs the runtime packages the app needs (Node 22 LTS, FFmpeg/FFprobe, Python venv
#      tooling, nginx, certbot, logrotate, rsync, sqlite-free — no database is installed because
#      MediaDock has none);
#   3. creates the unprivileged service user and the directory layout;
#   4. configures the UFW firewall (SSH + HTTP(S) only) — it does NOT open port 8080;
#   5. does NOT install the application (that is 10-install-app.sh) and never touches Render.
#
# Idempotent: safe to re-run. Nothing here allocates a paid resource.

set -euo pipefail

APP_USER="mediadock"
APP_GROUP="mediadock"
APP_ROOT="/opt/mediadock"
DATA_ROOT="/var/lib/mediadock"
LOG_ROOT="/var/log/mediadock"
ETC_ROOT="/etc/mediadock"
NODE_MAJOR="22"
SSH_PORT="${SSH_PORT:-22}"

log()  { printf '\033[1;36m[bootstrap]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[bootstrap] WARN:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[bootstrap] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || die "run as root: sudo bash $0"

ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"
log "architecture detected: ${ARCH}"
case "$ARCH" in
  arm64|aarch64) log "ARM64 confirmed — this is the Ampere A1 target." ;;
  amd64) warn "x86_64 host. The scripts work, but the Always Free target is ARM64 (Ampere A1)." ;;
  *) warn "unexpected architecture '${ARCH}' — verify that every binary below exists." ;;
esac

. /etc/os-release
log "OS: ${PRETTY_NAME:-unknown}"
[[ "${ID:-}" == "ubuntu" ]] || warn "these scripts target Ubuntu (22.04/24.04 LTS); '${ID:-unknown}' may differ."

export DEBIAN_FRONTEND=noninteractive
log "installing base packages (apt)…"
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg jq \
  ffmpeg \
  python3 python3-venv python3-pip \
  nginx certbot python3-certbot-nginx \
  logrotate ufw rsync git \
  cron

log "verifying FFmpeg/FFprobe (arm64 system builds)…"
ffmpeg -hide_banner -version | head -n 1
ffprobe -hide_banner -version | head -n 1
for encoder in libmp3lame aac; do
  if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q " ${encoder} "; then
    log "encoder available: ${encoder}"
  else
    warn "encoder '${encoder}' is missing — MediaDock will simply not offer that audio output."
  fi
done

# --------------------------------------------------------------------------- Node.js 22 LTS
CURRENT_NODE="$(command -v node >/dev/null 2>&1 && node -v || echo none)"
log "current Node: ${CURRENT_NODE}"
if [[ "$CURRENT_NODE" == v${NODE_MAJOR}.* ]]; then
  log "Node ${NODE_MAJOR} already installed."
else
  log "installing Node.js ${NODE_MAJOR} LTS from the NodeSource apt repository (arm64 packages)…"
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg
  echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -y
  apt-get install -y nodejs
  node -v
fi
command -v node >/dev/null || die "node is not on PATH after installation"

# --------------------------------------------------------------------------- service user + dirs
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  log "creating system user ${APP_USER}…"
  useradd --system --create-home --home-dir "$APP_ROOT" --shell /usr/sbin/nologin "$APP_USER"
else
  log "user ${APP_USER} already exists."
fi
usermod -aG "$APP_GROUP" "$APP_USER" 2>/dev/null || true

log "creating directory layout…"
install -d -m 0755 -o "$APP_USER" -g "$APP_GROUP" "$APP_ROOT"
install -d -m 0750 -o "$APP_USER" -g "$APP_GROUP" "$DATA_ROOT" "$DATA_ROOT/temp" "$DATA_ROOT/state"
install -d -m 0750 -o "$APP_USER" -g "$APP_GROUP" "$LOG_ROOT"
install -d -m 0750 -o root -g "$APP_GROUP" "$ETC_ROOT"
install -d -m 0755 /var/www/mediadock

# --------------------------------------------------------------------------- firewall
log "configuring UFW (SSH ${SSH_PORT}/tcp, 80/tcp, 443/tcp only)…"
ufw allow "${SSH_PORT}/tcp" comment 'ssh' >/dev/null
ufw allow 80/tcp comment 'http (ACME + redirect)' >/dev/null
ufw allow 443/tcp comment 'https' >/dev/null
# The API listens on 127.0.0.1:8080 behind nginx; 8080 must stay closed to the internet.
ufw deny 8080/tcp comment 'api must stay private' >/dev/null
ufw --force enable >/dev/null
ufw status verbose

log "bootstrap complete."
log "next: sudo bash 10-install-app.sh <git-repo-url> <git-ref>"
