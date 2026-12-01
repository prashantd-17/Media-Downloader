# ---------------------------------------------------------------------------
# MediaDock API image — API + in-process media worker.
# Build: docker build -f backend/Dockerfile -t mediadock-api ./backend
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app

# ffmpeg/ffprobe come from the static npm installers, but a system build keeps
# the image useful when an operator sets FFMPEG_PATH. python3 is only needed by
# yt-dlp's extractors, so it stays in the runtime image too.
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
    LOG_LEVEL=info

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system mediadock \
 && useradd --system --gid mediadock --home /app mediadock

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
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
