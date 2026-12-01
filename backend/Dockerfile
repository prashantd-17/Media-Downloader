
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
    YTDLP_PATH=yt-dlp \
    YTDLP_JS_RUNTIMES=node \
    JOB_CONCURRENCY=1 \
    YTDLP_EXTRACTOR_RETRIES=1 \
    YTDLP_MAX_ATTEMPTS=2

# Container hosts share egress IPs, so the image ships the conservative defaults explicitly rather
# than relying on them: one extraction at a time, capped extractor retries, cached inspections
# (INSPECT_CACHE_TTL_MS defaults to 120000 ms). See docs/DEPLOYMENT.md §9a.

ARG INSTALL_YTDLP=true

# yt-dlp solves YouTube's player (nsig/n) challenges in JavaScript and enables only `deno` by
# default. This image has no deno, but Node is already here (it runs the API), so the engine is
# pointed at Node — without a JS runtime yt-dlp silently degrades to a JS-less player client that
# frequently resolves no streams at all. The build fails if yt-dlp cannot see that runtime, so an
# image can never ship in a state where YouTube inspection is doomed.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 curl \
 && if [ "$INSTALL_YTDLP" != "false" ]; then \
      apt-get install -y --no-install-recommends python3-pip \
      && pip3 install --no-cache-dir --break-system-packages --upgrade yt-dlp \
      && yt-dlp --version \
      && yt-dlp --js-runtimes node --version \
      && python3 -c "from yt_dlp import YoutubeDL; r=[v for v in YoutubeDL({'js_runtimes': {'node': {}}, 'quiet': True, 'no_warnings': True})._js_runtimes.values() if v.info]; assert r, 'yt-dlp cannot see the node JavaScript runtime'; print('yt-dlp JS runtime:', ', '.join(f'{v.info.name}-{v.info.version}' for v in r))"; \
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

# Prove the unprivileged runtime user can execute both the engine and its JS runtime. Both used to
# be assumed; a PATH change in a future base image would otherwise only show up as empty results.
RUN node --version && yt-dlp --version && yt-dlp --js-runtimes node --version

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" > /dev/null || exit 1

CMD ["node", "src/server.js"]
