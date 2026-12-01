
# ---------------------------------------------------------------------------
# MediaDock API image — API + in-process media worker.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS deps

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force


FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    TEMP_DIR=/data/temp \
    LOG_LEVEL=info \
    ENABLE_YTDLP=true \
    YTDLP_PATH=yt-dlp

ARG INSTALL_YTDLP=true

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 curl \
 && if [ "$INSTALL_YTDLP" != "false" ]; then \
      apt-get install -y --no-install-recommends python3-pip \
      && pip3 install --no-cache-dir --break-system-packages --upgrade yt-dlp \
      && yt-dlp --version; \
    fi \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system mediadock \
 && useradd --system --gid mediadock --home /app mediadock

WORKDIR /app

# Copy dependencies
COPY --from=deps /app/node_modules ./node_modules

# Fix executable permissions
RUN chmod 755 /app/node_modules/@ffprobe-installer/linux-x64/ffprobe \
    && chmod 755 /app/node_modules/@ffmpeg-installer/linux-x64/ffmpeg

COPY --chown=mediadock:mediadock package.json ./
COPY --chown=mediadock:mediadock src ./src
COPY --chown=mediadock:mediadock scripts ./scripts

RUN mkdir -p /data/temp && chown -R mediadock:mediadock /data

VOLUME ["/data/temp"]

USER mediadock

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1

CMD ["node", "src/server.js"]
