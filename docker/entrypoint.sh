#!/bin/sh
# Runs before nginx starts (mounted into /docker-entrypoint.d/ by the Dockerfile).
#
#   MEDIADOCK_API_BASE_URL   absolute API base the browser calls, e.g.
#                            https://mediadock-api.onrender.com/api
#   MEDIADOCK_API_UPSTREAM   optional same-origin proxy target for /api, e.g. http://api:8080
#
# With neither set the app keeps its built-in same-origin /api default, which is
# correct when a reverse proxy in front of the container handles /api.
set -eu

CONFIG_FILE=/usr/share/nginx/html/config.js
NGINX_CONF=/etc/nginx/conf.d/default.conf

cat > "$CONFIG_FILE" <<EOF
/* Generated at container start by docker/entrypoint.sh — do not edit inside the image. */
window.__MEDIADOCK_CONFIG__ = window.__MEDIADOCK_CONFIG__ || {};
window.__MEDIADOCK_CONFIG__.apiBaseUrl = '${MEDIADOCK_API_BASE_URL}';
EOF

if [ -n "${MEDIADOCK_API_UPSTREAM}" ]; then
  # Same-origin mode: nginx streams /api (including SSE) to the API container.
  API_HOST=$(printf '%s' "$MEDIADOCK_API_UPSTREAM" | sed -E 's#^https?://##; s#/+$##')

  # Keep this block inside a server{}-level include so the rest of nginx.conf stays declarative.
  cat > /etc/nginx/mediadock-api.conf <<EOF
location /api/ {
  proxy_pass http://${API_HOST};
  proxy_http_version 1.1;
  proxy_set_header Host \$host;
  proxy_set_header X-Real-IP \$remote_addr;
  proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto \$scheme;

  # Server-Sent Events must not be buffered or timed out.
  proxy_buffering off;
  proxy_cache off;
  proxy_read_timeout 3600s;
  add_header X-Accel-Buffering "no" always;
}
EOF

  echo "[mediadock] /api proxied to ${API_HOST}"
else
  # The include target must exist for nginx to start; an empty file is valid.
  : > /etc/nginx/mediadock-api.conf
fi

echo "[mediadock] runtime config written (apiBaseUrl='${MEDIADOCK_API_BASE_URL}')"
