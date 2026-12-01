# ---------------------------------------------------------------------------
# MediaDock web image — static Angular build served by nginx.
# Build: docker build -t mediadock-web .
# Run:   docker run -p 8088:80 -e MEDIADOCK_API_BASE_URL=http://localhost:8080/api mediadock-web
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps && npm cache clean --force

COPY angular.json tsconfig.json tsconfig.app.json tsconfig.spec.json proxy.conf.json ./
COPY public ./public
COPY src ./src

# Runtime configuration is injected by the entrypoint, so the build stays environment-agnostic.
RUN npx ng build --configuration production

FROM nginx:1.27-alpine AS runtime

ENV MEDIADOCK_API_BASE_URL="" \
    MEDIADOCK_API_UPSTREAM=""

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
RUN : > /etc/nginx/mediadock-api.conf
COPY docker/entrypoint.sh /docker-entrypoint.d/40-mediadock-config.sh
RUN chmod +x /docker-entrypoint.d/40-mediadock-config.sh

COPY --from=build /app/dist/mediadock/browser /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
