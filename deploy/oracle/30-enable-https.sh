#!/usr/bin/env bash
#
# MediaDock — obtain a Let's Encrypt certificate for the nginx site and switch it to HTTPS.
#
#   sudo bash 30-enable-https.sh mediadock.example.com you@example.com
#
# Requires: DNS A/AAAA record for the domain already pointing at this instance, and inbound 80/443
# allowed both in UFW (00-bootstrap.sh) and in the OCI VCN Security List — the second one is in the
# cloud console and cannot be automated from the instance.
#
# certbot --nginx rewrites the port-80 server block to redirect to HTTPS and adds the TLS listener.

set -euo pipefail

DOMAIN="${1:-}"
EMAIL="${2:-}"
NGINX_SITE="/etc/nginx/sites-available/mediadock"

log() { printf '[https] %s\n' "$*"; }
die() { printf '[https] ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || die "run as root"
[[ -n "$DOMAIN" && -n "$EMAIL" ]] || die "usage: 30-enable-https.sh <domain> <email>"
[[ -f "$NGINX_SITE" ]] || die "nginx site missing — run 10-install-app.sh first"

log "pointing the nginx server_name at ${DOMAIN}"
sed -i "s/server_name .*/server_name ${DOMAIN};/" "$NGINX_SITE"
nginx -t

log "checking that ${DOMAIN} resolves to this host…"
RESOLVED="$(getent ahosts "$DOMAIN" | awk 'NR==1 {print $1}')"
PUBLIC="$(curl -fsS --max-time 5 https://api.ipify.org || echo unknown)"
log "dns: ${RESOLVED:-none} · public ip: ${PUBLIC}"
[[ -z "$RESOLVED" ]] && die "no DNS answer for ${DOMAIN} — create the A record first"
[[ "$RESOLVED" != "$PUBLIC" ]] && log "WARNING: DNS and public IP differ; certbot will likely fail validation"

log "requesting the certificate (nginx plugin, redirect enabled)…"
certbot --nginx --non-interactive --agree-tos --redirect \
  --hsts --staple-ocsp -m "$EMAIL" -d "$DOMAIN"

systemctl reload nginx
log "verifying…"
curl -fsS "https://${DOMAIN}/api/health" | jq '{status, version}' || die "HTTPS health check failed"
log "TLS enabled for ${DOMAIN}."
log "set FRONTEND_URL/CORS_ORIGINS to https://${DOMAIN} in /etc/mediadock/api.env and restart the API."
